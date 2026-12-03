/* ==========================================================================
   Admin panel configuration. These values are PUBLIC by design:
   the publishable (anon) key only lets a browser talk to Supabase; what it
   may read or change is decided by the database's Row Level Security.
   Never put the service_role key, the Google Translate key or any other
   secret in this file.
   ========================================================================== */
export const CONFIG = Object.freeze({
  supabaseUrl: 'https://YOUR-PROJECT-REF.supabase.co',
  supabaseAnonKey: 'YOUR-SUPABASE-PUBLISHABLE-OR-ANON-KEY',
  siteUrl: 'https://flattumlegesenter.com',
  adminPath: '/admin/',
  idleMinutes: 30,          // sign out after this long without activity
  imageBucket: 'announcement-images',
  maxImageBytes: 5 * 1024 * 1024,
});
