export const config = { maxDuration: 30 };

let chats = [];
let counter = 0;

export function GET(req, res) {
  res.status(200).json(chats);
}

export function POST(req, res) {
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
}
