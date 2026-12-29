export const config = { maxDuration: 30 };

export default function handler(req, res) {
  if (req.method === 'GET') {
    res.status(200).json({ members: [], providers: [] });
  } else {
    res.status(405).json({ error: { code: 'METHOD_NOT_ALLOWED' } });
  }
}
