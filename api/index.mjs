// Minimal Vercel serverless handler
export default async function handler(req) {
  return new Response(JSON.stringify({ test: 'ok' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

export const config = {
  maxDuration: 30,
};
