import Anthropic from '@anthropic-ai/sdk';
import { isAdmin } from '../lib/auth.mjs';
export default async req => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  if (!isAdmin(req)) return Response.json({ error: 'נדרשת כניסת מנהל' }, { status: 401 });
  const { prompt, images = [] } = await req.json();
  try {
    const client = new Anthropic();
    const content = [
      ...images.slice(0, 3).map(i => ({ type: 'image', source: { type: 'base64', media_type: i.type || 'image/png', data: i.data } })),
      { type: 'text', text: prompt + '\n\nRespond with ONLY the JSON value, no markdown fences, no commentary.' }
    ];
    const msg = await client.messages.create({ model: process.env.OCR_MODEL || 'claude-sonnet-5-5', max_tokens: 8000, messages: [{ role: 'user', content }] });
    const txt = msg.content.filter(c => c.type === 'text').map(c => c.text).join('');
    const s = txt.replace(/```(json)?/g, '');
    const a = s.search(/[{[]/), z = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
    return Response.json({ result: JSON.parse(s.slice(a, z + 1)) });
  } catch (e) {
    return Response.json({ error: 'קריאת הצילום נכשלה: ' + (e.message || e) }, { status: 500 });
  }
};
export const config = { path: '/api/ocr' };
