export const config = { maxDuration: 30 };

let chats = [];
let counter = 0;

export default function handler(req, res) {
  if (req.method === 'GET') {
    res.status(200).json(chats);
  } else if (req.method === 'POST') {
    const body = req.body || {};
    const chat = {
      id: `chat_${++counter}`,
      title: body.title || 'محادثة جديدة',
      created_at: Date.now(),
      updated_at: Date.now(),
      items: [],
    };
    chats.push(chat);
    res.status(201).json(chat);
  } else {
    res.status(405).json({ error: { code: 'METHOD_NOT_ALLOWED' } });
  }
}
