// Does the user's latest message ask for a file? If so, the chair's reply is not shortened (a file must be whole).
const ASK = /(ملف|ملفات|صفحة|جدول|مستند|تقرير|كود|سكربت|سكريبت|file|files|html|csv|json|svg|markdown|\.md\b|page|spreadsheet|document|script|code)/i;
export const asksForFile = (text) => ASK.test(String(text || ''));

// The chair is told how to write a file. The parsing side is in web/js/files.js.

// Read by the chair, so that a request for a file gets a file back.
export const FILE_NOTE = {
  ar: 'إذا طلب صاحب المحادثة ملفاً (صفحة أو مستنداً أو جدولاً أو كوداً أو غيره)، فاكتب الملف كاملاً في كتلة كود واحدة، وسطرها الأول هو: ```file:اسم.امتداد — مثال: ```file:index.html أو ```file:data.csv (الاسم بالإنجليزية وبلا مسافات). اكتب ملفاً واحداً في الرد، وجملة قصيرة قبل الكتلة وبعدها فقط. لا تضع داخل الملف شرحاً أو اعتذاراً.',
  en: 'If the user asks for a file (a page, a document, a spreadsheet, code or anything else), write the whole file in one code block whose first line is ```file:name.ext, for example ```file:index.html or ```file:data.csv (plain ASCII name, no spaces). Write one file per reply, with one short sentence before and after the block. Put no explanation or apology inside the file.',
};
