import { handlers } from '../_lib/auth-handlers.js';

// /api/auth/login | refresh | logout | signup | forgot | reset | delete-account  →  دالة واحدة
export default function handler(req, res) {
  const action = String(req.query.action ?? '');
  if (!Object.hasOwn(handlers, action)) { // hasOwn كي لا يُقبل مثل "constructor"
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).json({ error: 'not_found' });
  }
  return handlers[action](req, res);
}
