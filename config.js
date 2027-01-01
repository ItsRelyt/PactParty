// Paste your values from Supabase → Project Settings → API.
// The anon key is safe to expose in the browser because Row Level Security protects the data.
window.PACT_CONFIG = {
  supabaseUrl: 'https://qfrgnevkhtxjwetfcxkc.supabase.co',
  supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFmcmduZXZraHR4andldGZjeGtjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc5NTkwMTgsImV4cCI6MjExMzUzNTAxOH0.dJVcl-NA8WJ20uSLwo7fG5P-0ogrUzUYrNoGppb7DSE',
  // Web Push public key (VAPID) — not a secret. This is the public half of the project's
  // VAPID key pair; the private half lives in Supabase secrets (VAPID_PRIVATE_KEY).
  vapidPublicKey: 'BCig5jdG_m1kOPpqP6DFBaQzt173aDgiFI3kppVT8yyLsO63eecQ4kaX9rAQSwvaXSZJHqgJorOd7FW3agtkrRk',
};
