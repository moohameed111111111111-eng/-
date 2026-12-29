export const config = { maxDuration: 30 };

let settings = { language: 'ar', theme: 'dark' };

export default function handler(req, res) {
  if (req.method === 'GET') {
    res.status(200).json(settings);
  } else if (req.method === 'PUT') {
    settings = { ...settings, ...req.body };
    res.status(200).json(settings);
  } else {
    res.status(405).json({ error: { code: 'METHOD_NOT_ALLOWED' } });
  }
}
