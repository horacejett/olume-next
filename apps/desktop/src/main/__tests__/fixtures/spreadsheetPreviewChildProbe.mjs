const module = await import(process.env.OLUME_SPREADSHEET_PREVIEW_MODULE);
const { respondToSpreadsheetPreviewRequest } = module.default ?? module;

process.on('message', (message) => {
  void respondToSpreadsheetPreviewRequest(message).then((response) => {
    if (response) process.send(response);
  });
});
