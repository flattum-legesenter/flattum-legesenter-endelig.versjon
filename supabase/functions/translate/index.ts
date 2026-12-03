// Supabase Edge Function entry point. All logic lives in handler.js (tested in tests/unit).
// Required secrets: GOOGLE_TRANSLATE_API_KEY, ALLOWED_ORIGINS.
// SUPABASE_URL and SUPABASE_ANON_KEY are provided by Supabase automatically.
import { handle } from './handler.js';

Deno.serve((req: Request) => handle(req, Deno.env.toObject(), fetch));
