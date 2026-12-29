export const config = { maxDuration: 30 };

export default function handler(req, res) {
  if (req.method === 'GET') {
    res.status(200).json({ members: 4, connected: 4 });
  } else {
    res.status(405).json({ error: { code: 'METHOD_NOT_ALLOWED' } });
  }
}
