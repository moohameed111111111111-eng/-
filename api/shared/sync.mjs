export const config = { maxDuration: 30 };

export default function handler(req, res) {
  if (req.method === 'POST') {
    res.status(200).json({ changed: false });
  } else {
    res.status(405).json({ error: { code: 'METHOD_NOT_ALLOWED' } });
  }
}
