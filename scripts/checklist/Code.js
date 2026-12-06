/* global ContentService, LockService, PropertiesService, SpreadsheetApp, Utilities */

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- Apps Script invokes this entry point.
function doPost(event) {
  const properties = PropertiesService.getScriptProperties();
  const key = properties.getProperty('CHECKLIST_SIGNING_KEY');
  const task = getSignedTask(event?.postData?.contents, key);
  if (!task) return reply('unauthorized');

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return reply('busy');
  try {
    const spreadsheet = SpreadsheetApp.openById(
      properties.getProperty('CHECKLIST_SPREADSHEET_ID'),
    );
    return reply(markDone(spreadsheet, task), task);
  } finally {
    lock.releaseLock();
  }
}

function getSignedTask(body, key) {
  if (!body || body.length > 512 || !/^[0-9a-f]{64}$/.test(key ?? ''))
    return null;

  try {
    const { payload, signature } = JSON.parse(body);
    if (typeof payload !== 'string' || !/^[0-9a-f]{64}$/.test(signature))
      return null;
    const bytes = Utilities.computeHmacSha256Signature(
      payload,
      key,
      Utilities.Charset.UTF_8,
    );
    const expected = bytes
      .map((byte) => (byte & 255).toString(16).padStart(2, '0'))
      .join('');
    let difference = 0;
    for (let i = 0; i < expected.length; i++) {
      difference |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
    }
    if (difference !== 0) return null;

    const { task, time } = JSON.parse(payload);
    if (typeof task !== 'string' || !/^[1-5]\.[1-9]\d*$/.test(task))
      return null;
    return Number.isSafeInteger(time) && Math.abs(Date.now() - time) <= 300000
      ? task
      : null;
  } catch {
    return null;
  }
}

function markDone(spreadsheet, task) {
  const phase = spreadsheet.getSheetByName(`Phase ${task.charAt(0)}`);
  const headers = phase?.getRange('A5:C5').getDisplayValues()[0];
  if (headers?.join('|') !== 'Done|No.|Task') return 'layout_changed';

  const count = phase.getLastRow() - 5;
  if (count < 1) return 'row_missing';
  const rows = phase.getRange(6, 2, count, 2).getDisplayValues();
  const matches = rows.flatMap(([number, title], index) =>
    number.trim() === task && title.trim() ? [index + 6] : [],
  );
  if (!matches.length) return 'row_missing';
  if (matches.length > 1) return 'row_duplicate';

  const done = phase.getRange(matches[0], 1);
  if (done.getValue() === '✔' && !done.getFormula()) return 'already_done';

  const validation = done.getDataValidation();
  if (
    !done.isBlank() ||
    validation?.getCriteriaType() !==
      SpreadsheetApp.DataValidationCriteria.VALUE_IN_LIST ||
    !validation.getCriteriaValues()[0].includes('✔')
  ) {
    return 'done_cell_changed';
  }

  done.setValue('✔');
  SpreadsheetApp.flush();
  return 'updated';
}

function reply(status, task) {
  return ContentService.createTextOutput(
    JSON.stringify({ status, task }),
  ).setMimeType(ContentService.MimeType.JSON);
}
