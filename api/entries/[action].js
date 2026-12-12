// The ONE entry function: /api/entries/create, order, capture, status and webhook all arrive here.
// Draft, switched off, and excluded from deploys by `/api/entries/` in .vercelignore. See docs/in-app-entry.md.
import { handle } from './_lib/router.js';

export default function handler(req, res) {
  return handle(req, res);
}
