import crypto from 'node:crypto';
export const code = () => process.env.ADMIN_CODE || '';
export const tokenFor = c => crypto.createHmac('sha256', (process.env.TOKEN_SECRET || 'scoreboard') + ':' + c).update('admin').digest('hex');
export const isAdmin = req => { const c = code(); return !!c && req.headers.get('x-auth') === tokenFor(c); };
