// 利用申請と、利用申請の施設のフォーム: 申請の状況に合わせて入力できる項目を切り替え、ほかの申請との重なりを知らせる。
// 重なりの確認は、フロー「利用申請の承認」でも行う。
var KoseForm = window.KoseForm || {};
window.KoseForm = KoseForm;

(function () {
  "use strict";
  const DRAFT = 100000000; // 下書き
  const APPLIED = 100000001; // 申請中
  const APPROVED = 100000002; // 承認
  const RETURNED = 100000004; // 差し戻し
  const CANCELED = 100000005; // 取り消し
  // 今の状況から、フォームで選べる状況（ほかの状況は、フローが書き込む）
  const NEXT = { [DRAFT]: [APPLIED], [RETURNED]: [APPLIED, CANCELED], [APPLIED]: [CANCELED], [APPROVED]: [CANCELED], [CANCELED]: [DRAFT] };
  const LOCKED = ["ya_startdatetime", "ya_enddatetime", "ya_approver"]; // 申請した後は変えられない項目
  const NOTICE = "ya_overlap";

  const value = (form, name) => {
    const attribute = form.getAttribute(name);
    return attribute ? attribute.getValue() : null;
  };
  const guid = (id) => id.replace(/[{}]/g, "").toLowerCase();
  const lookupId = (form, name) => {
    const v = value(form, name);
    return v && v.length ? guid(v[0].id) : null;
  };
  const editable = (progress) => progress === null || progress === undefined || progress === DRAFT || progress === RETURNED;
  const day = (text) => new Date(text).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

  // 期間が重なる、申請中か承認の申請を探す。facility が null なら、申請に登録した施設すべてについて探す
  async function findOverlaps(request, start, end, facility) {
    const other = `<attribute name="ya_id" /><attribute name="ya_startdatetime" /><attribute name="ya_enddatetime" /><attribute name="ya_progress" />
      <filter><condition attribute="statecode" operator="eq" value="0" /><condition attribute="ya_requestid" operator="ne" value="${request}" />
      <condition attribute="ya_startdatetime" operator="lt" value="${end.toISOString()}" /><condition attribute="ya_enddatetime" operator="gt" value="${start.toISOString()}" />
      <condition attribute="ya_progress" operator="in"><value>${APPLIED}</value><value>${APPROVED}</value></condition></filter>`;
    const name = '<link-entity name="ya_facility" from="ya_facilityid" to="ya_facility" alias="f"><attribute name="ya_name" /></link-entity>';
    const booked = `<link-entity name="ya_request" from="ya_requestid" to="ya_request" alias="r">${other}</link-entity>`;
    const active = '<condition attribute="statecode" operator="eq" value="0" />';
    const xml = facility
      ? `<fetch top="20"><entity name="ya_requestfacility"><attribute name="ya_requestfacilityid" /><filter>${active}<condition attribute="ya_facility" operator="eq" value="${facility}" /></filter>${name}${booked}</entity></fetch>`
      : `<fetch top="20"><entity name="ya_requestfacility"><attribute name="ya_requestfacilityid" /><filter>${active}<condition attribute="ya_request" operator="eq" value="${request}" /></filter>${name}
        <link-entity name="ya_requestfacility" from="ya_facility" to="ya_facility" alias="o"><filter>${active}</filter>${booked}</link-entity></entity></fetch>`;
    const result = await Xrm.WebApi.retrieveMultipleRecords("ya_requestfacility", "?fetchXml=" + encodeURIComponent(xml));
    return result.entities.map((e) => `${e["f.ya_name"]}: ${day(e["r.ya_startdatetime"])}～${day(e["r.ya_enddatetime"])} (ID ${e["r.ya_id"]}、${e["r.ya_progress"] === APPROVED ? "承認済み" : "申請中"})`);
  }

  async function notify(form, turn, request, start, end, facility) {
    let message = "";
    try {
      const found = await findOverlaps(request, start, end, facility);
      if (found.length) {
        message = `ほかの申請と時間が重なっています。${found.slice(0, 5).join("、")}${found.length > 5 ? "、ほか" : ""}`;
      }
    } catch (error) {
      message = "ほかの申請との重なりを確認できませんでした。";
    }
    if (turn !== form.koseTurn) {
      return; // 確認の間に、入力が変わった
    }
    form.ui.clearFormNotification(NOTICE);
    if (message) {
      form.ui.setFormNotification(message, "WARNING", NOTICE);
    }
  }

  // ---- 利用申請
  function checkPeriod(form) {
    const start = value(form, "ya_startdatetime");
    const end = value(form, "ya_enddatetime");
    const wrong = Boolean(start && end && end <= start);
    const control = form.getControl("ya_enddatetime");
    if (control) {
      if (wrong) {
        control.setNotification("終了日時は、開始日時より後にしてください。", "ya_period");
      } else {
        control.clearNotification("ya_period");
      }
    }
    form.koseTurn = (form.koseTurn || 0) + 1;
    const id = form.data.entity.getId();
    const progress = value(form, "ya_progress");
    if (id && start && end && !wrong && (editable(progress) || progress === APPLIED)) {
      notify(form, form.koseTurn, guid(id), start, end, null);
    } else {
      form.ui.clearFormNotification(NOTICE);
    }
  }

  function checkProgress(form) {
    const attribute = form.getAttribute("ya_approver");
    if (attribute) {
      attribute.setRequiredLevel(value(form, "ya_progress") === APPLIED ? "required" : "none");
    }
  }

  function refresh(form) {
    const progress = value(form, "ya_progress");
    const saved = progress === null ? DRAFT : progress;
    const isNew = !form.data.entity.getId();
    const control = form.getControl("ya_progress");
    // 施設は保存した後に登録するので、新規のフォームでは下書きだけにする
    const next = isNew ? [] : NEXT[saved] || [];
    const options = form.getAttribute("ya_progress").getOptions();
    control.clearOptions();
    options.filter((o) => o.value === saved || next.includes(o.value)).forEach((o) => control.addOption(o));
    control.setDisabled(next.length === 0);
    LOCKED.forEach((name) => {
      const c = form.getControl(name);
      if (c) {
        c.setDisabled(!editable(saved));
      }
    });
    checkProgress(form);
    checkPeriod(form);
  }

  KoseForm.onLoadRequest = function (context) {
    const form = context.getFormContext();
    ["ya_startdatetime", "ya_enddatetime"].forEach((name) => form.getAttribute(name).addOnChange(() => checkPeriod(form)));
    form.getAttribute("ya_progress").addOnChange(() => checkProgress(form));
    form.data.entity.addOnPostSave(() => refresh(form));
    const grid = form.getControl("facilities");
    if (grid && grid.addOnLoad) {
      grid.addOnLoad(() => checkPeriod(form));
    }
    refresh(form);
  };

  // ---- 利用申請の施設
  async function checkFacility(form) {
    form.koseTurn = (form.koseTurn || 0) + 1;
    const turn = form.koseTurn;
    const request = lookupId(form, "ya_request");
    const facility = value(form, "ya_facility");
    form.ui.clearFormNotification(NOTICE);
    if (!request) {
      return;
    }
    let row;
    try {
      row = await Xrm.WebApi.retrieveRecord("ya_request", request, "?$select=ya_startdatetime,ya_enddatetime,ya_progress");
    } catch (error) {
      form.ui.setFormNotification("利用申請を読み込めませんでした。", "WARNING", NOTICE);
      return;
    }
    if (turn !== form.koseTurn) {
      return;
    }
    const open = editable(row.ya_progress);
    ["ya_request", "ya_facility"].forEach((name) => form.getControl(name).setDisabled(!open));
    if (!open) {
      form.ui.setFormNotification("申請した後は、施設を変更できません。変更するときは、利用申請を取り消してから下書きに戻してください。", "INFO", NOTICE);
      return;
    }
    if (facility && row.ya_startdatetime && row.ya_enddatetime) {
      await notify(form, turn, request, new Date(row.ya_startdatetime), new Date(row.ya_enddatetime), guid(facility[0].id));
    }
  }

  KoseForm.onLoadFacility = function (context) {
    const form = context.getFormContext();
    const name = form.getAttribute("ya_name");
    form.getAttribute("ya_facility").addOnChange(() => {
      const facility = value(form, "ya_facility");
      name.setValue(facility ? facility[0].name : null);
      checkFacility(form);
    });
    form.getAttribute("ya_request").addOnChange(() => checkFacility(form));
    checkFacility(form);
  };
})();
