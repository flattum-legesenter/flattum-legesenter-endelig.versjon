# Adminpanel – Flattum Legesenter

Adminpanelet ligger på **https://flattumlegesenter.com/admin/**. Ansatte logger inn med Google og kan
skrive kunngjøringer (oversettes automatisk til alle språk på nettsiden), endre åpningstider i kalenderen
og – avhengig av rolle – administrere tilgang.

> Systemet er **kun** for innhold på nettsiden og åpningstider. Det skal aldri inneholde pasientopplysninger.

---

## 1. Arkitektur

```
GitHub Pages (statisk, som i dag)               Supabase (EU-region)
┌──────────────────────────────────┐           ┌───────────────────────────────────────────┐
│ index.html  ── site-content.js ──┼─ les ────▶│ rpc/site_content  (kun publisert innhold) │
│ /admin/     ── auth.js, api.js ──┼─ JWT ────▶│ Postgres + Row Level Security             │
│                                  │           │ Auth (Google) + «Before User Created»-hook │
└──────────────────────────────────┘           │ Edge Function «translate» ──▶ Google      │
                                               │ Storage: announcement-images (bilder)     │
                                               └───────────────────────────────────────────┘
```

GitHub Pages kan ikke kjøre kode på serveren. All sikkerhet håndheves derfor i Supabase:

* **Hvem er ansatt** avgjøres i databasen (`public.staff`) for hver eneste forespørsel, ut fra den
  Google-verifiserte e-posten i innloggingstokenet.
* **Row Level Security** er slått på for alle tabeller. Supabase sine standardrettigheter er fjernet og
  erstattet med det minste hver rolle trenger.
* **Endringer av tilgang, publisering og maskinoversettelser** går bare gjennom databasefunksjoner som
  sjekker rollen først. Nettleseren kan ikke skrive disse feltene direkte.
* **Ukjente Google-kontoer** stoppes allerede ved første innlogging av auth-hooken, før det finnes en bruker.

### Filer

| Sti | Innhold |
|---|---|
| `admin/` | Adminpanelet (ren JavaScript, ingen tredjepartsbiblioteker, egen CSP) |
| `assets/js/site-content.js` | Henter publiserte kunngjøringer og kalenderendringer til nettsiden |
| `assets/js/richtext.js` | Felles innholdsformat (finnes også i `admin/js/` og `supabase/functions/_shared/` – testene sjekker at de er like) |
| `index.html` | Nettsiden, med fem små tillegg i skriptet (se `tools/apply-public-integration.py`) |
| `supabase/migrations/` | Databaseskjema, tilgangsregler, revisjonslogg, flytting av dagens kunngjøringer |
| `supabase/private/` | **Ikke i git.** Superbrukerne (e-postadresser). Repoet er offentlig. |
| `supabase/functions/translate/` | Oversettelse via Google Cloud Translation |
| `tests/` | Database-, enhets- og nettlesertester |

---

## 2. Roller

| Rolle | Kan |
|---|---|
| **Redaktør** | Skrive, oversette, rette og publisere kunngjøringer. Endre kalenderen. |
| **Administrator** | Som redaktør + slette kunngjøringer, legge til / endre / fjerne **redaktører**, se aktivitetsloggen. |
| **Superbruker** | Alt, inkludert å gi og fjerne administrator- og superbrukertilgang. |

Regler som databasen håndhever:
* Bare superbrukere kan gi superbrukertilgang.
* Ingen kan endre sin egen rolle eller fjerne seg selv.
* En superbruker må først få en annen rolle før tilgangen kan fjernes (beskytter mot uhell).
* Når tilgang fjernes, slettes personens innloggingsbruker: alle økter avsluttes med en gang.

### Gi en ny ansatt tilgang
1. Logg inn som administrator eller superbruker → **Ansatte** → **Legg til ansatt**.
2. Skriv nøyaktig den Google-kontoen personen bruker (f.eks. `navn@gmail.com` eller jobbkonto i Google Workspace).
3. Velg rolle → **Gi tilgang**. Personen kan logge inn med en gang.

---

## 3. Kunngjøringer og automatisk oversettelse

1. Skriv tittel og tekst på ett språk (velg språk ved opprettelse; norsk er standard).
2. **Lagre og oversett** – teksten sendes til Google Translate for alle andre språk som er slått på i
   tabellen `languages` (samme sju som nettsiden: nb, en, ar, pl, uk, so, lt).
3. Se over hvert språk (øye-ikonet), rett ved behov (**Rediger** → lagres som «manuelt rettet»).
4. **Publiser**. Databasen nekter å publisere hvis ett eneste språk mangler, har feilet eller er utdatert.

Slik er det sikret at ingenting går tapt eller blir feil:
* **Formatering og lenker bevares.** Teksten lagres som et lite JSON-dokument (aldri HTML). Til Google sendes
  fet/kursiv som enkle merker og lenker bare som et nummer – lenkeadressen forlater aldri systemet og kan
  derfor ikke endres av oversettelsen.
* **Telefonnumre, klokkeslett, datoer, e-post, nettadresser** og navn som «Flattum Legesenter» og
  «Helsenorge» merkes som «ikke oversett».
* **Ingen ny informasjon:** maskinoversettelse oversetter bare det som står; resultatet tolkes strengt og
  kan ikke inneholde annet enn tekst, fet, kursiv, lister og de opprinnelige lenkene.
* **Utdaterte språk oppdages:** hver oversettelse husker hvilken versjon av originalen den ble laget fra.
  Endres originalen, merkes språkene «Utdatert».
* **Manuelle rettelser overskrives aldri i stillhet.** Er et språk rettet av en person, spør panelet før
  det erstattes.
* **Feil håndteres trygt:** feiler et språk (f.eks. kvote brukt opp), vises feilen ved språket, du kan
  prøve igjen for akkurat det språket, og publisering er blokkert til alt er i orden.
* **Den offentlige siden endres ikke før publisering lykkes.** Endringer etter publisering vises som
  «Upubliserte endringer»; nettsiden viser forrige publiserte versjon til du publiserer på nytt.

Kunngjøringene som lå på nettsiden fra før er flyttet inn med sine eksisterende oversettelser (merket som
manuelle), i samme rekkefølge og med samme datoregler.

---

## 4. Kalender

Vanlige hverdager (08:30–15:00), helger og offentlige helligdager håndteres automatisk. Kalenderen er for
**unntakene**: stengte dager, endrede tider, ekstra åpne dager og beskjeder. Hver oppføring har dato eller
periode, status, tider, tittel, beskrivelse og tilleggsinformasjon. Endringer vises på nettsiden med en gang
(ukeoversikten, «åpent nå» og en boks «Endringer i åpningstiden» med beskrivelsen).

Titler og beskrivelser oversettes automatisk. Mens et språk ikke er oversatt, vises den norske teksten
(merket som reserve i dataene – den presenteres ikke som en oversettelse).

> **Rettet samtidig:** nettsiden kjente bare de bevegelige helligdagene (påske, Kristi himmelfart, pinse)
> for 2025 og 2026. De regnes nå ut for alle år.

---

## 5. Oppsett før produksjon

Gjør stegene i rekkefølge. **Ikke flett inn pull requesten før steg 1–9 er gjort.**
(Gjør du det likevel, skjer det ingenting farlig: panelet viser «ikke satt opp ennå», og nettsiden viser
dagens innhold.)

### 1. Supabase-prosjekt
* Opprett et prosjekt på supabase.com, region **EU** (Frankfurt eller Stockholm). Sett et sterkt databasepassord.
* Notér **Project URL** og **publishable/anon key** (Project Settings → API). Disse er offentlige.
* **Service role key** og databasepassord er hemmelige – skal aldri inn i kode, GitHub eller nettleser.

### 2. Google-innlogging
1. Google Cloud Console → nytt prosjekt → **OAuth consent screen**: type *External*, appnavn
   «Flattum Legesenter Admin», støtte-e-post, autorisert domene `flattumlegesenter.com` og `supabase.co`.
   Scopes: bare `email`, `profile`, `openid`.
2. **Credentials → Create OAuth client ID → Web application**
   * Authorized JavaScript origins: `https://flattumlegesenter.com`
   * Authorized redirect URI: `https://<PROJECT-REF>.supabase.co/auth/v1/callback`
3. Supabase → Authentication → Providers → **Google**: lim inn Client ID og Client secret, slå på.
4. Slå **av** alle andre innloggingsmetoder (Email, Phone, Anonymous osv.).

### 3. Innloggingsinnstillinger i Supabase
* Authentication → URL Configuration: **Site URL** `https://flattumlegesenter.com`,
  **Redirect URLs**: bare `https://flattumlegesenter.com/admin/`.
* La «Allow new users to sign up» være **på** – auth-hooken under avgjør hvem som slipper inn
  (er den av, kan heller ikke nye ansatte logge inn første gang).
* Authentication → Sessions/JWT: sett levetid for tilgangstoken til **900 sekunder** (15 min) og behold
  «refresh token reuse detection». På Pro-plan: slå på tidsbegrensning og inaktivitetsgrense for økter.

### 4. Database
Med Supabase CLI fra repoet:
```bash
supabase init                 # bare første gang; lager supabase/config.toml
supabase link --project-ref <PROJECT-REF>
supabase db push              # kjører supabase/migrations/
```
Kjør deretter **superbrukerfilen** (du har fått den separat – den ligger ikke i GitHub) i
Supabase → SQL Editor, eller legg den i `supabase/private/` og kjør
`psql "$DATABASE_URL" -f supabase/private/20261203120100_seed_superusers.sql`.

Alternativ uten CLI: lim inn filene i SQL Editor i denne rekkefølgen:
`20261203120000_admin_core.sql`, superbrukerfilen, `20261203120200_seed_existing_notices.sql`.

### 5. Auth-hook (stopper ukjente kontoer)
Authentication → **Hooks** → *Before User Created* → type **Postgres** → funksjon `public.hook_before_user_created`.

### 6. Google Translate
1. Google Cloud Console → aktiver **Cloud Translation API** (krever fakturering).
2. Credentials → **API key** → *Restrict key* → API restrictions: bare *Cloud Translation API*.
3. Sett en kvote (Quotas: tegn per dag) og et budsjettvarsel (Billing → Budgets).

### 7. Oversettelsesfunksjonen
```bash
supabase functions deploy translate
supabase secrets set GOOGLE_TRANSLATE_API_KEY=<nøkkelen fra steg 6> ALLOWED_ORIGINS=https://flattumlegesenter.com
```

### 8. Offentlige innstillinger i koden
Sett Project URL og publishable/anon key i **to** filer:
* `admin/js/config.js` (`supabaseUrl`, `supabaseAnonKey`)
* `assets/js/site-content.js` (`CONFIG.supabaseUrl`, `CONFIG.supabaseAnonKey`)

### 9. GitHub Pages
Repository → Settings → Pages → kryss av **Enforce HTTPS**.

### 10. Test i produksjon (sjekkliste)
- [ ] Begge superbrukere kan logge inn.
- [ ] En Google-konto som ikke er lagt til, blir avvist (og vises som «Innlogging avvist» i aktivitetsloggen).
- [ ] En redaktør ser ikke «Ansatte» eller «Aktivitetslogg».
- [ ] Ny kunngjøring → Lagre og oversett → alle sju språk grønne → Publiser → synlig på nettsiden på alle språk.
- [ ] Stengt dag i kalenderen vises i ukeoversikten og «åpent nå».
- [ ] Siden lastet på nytt viser fortsatt endringene.
- [ ] Fungerer på mobil.

---

## 6. Hemmeligheter og miljøvariabler

| Navn | Hvor | Hemmelig? |
|---|---|---|
| `GOOGLE_TRANSLATE_API_KEY` | Supabase → Edge Functions → Secrets | **Ja** |
| `ALLOWED_ORIGINS` | Supabase → Edge Functions → Secrets (`https://flattumlegesenter.com`) | Nei |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | Settes automatisk av Supabase for Edge Functions | Nei |
| Google OAuth Client ID / Secret | Supabase → Authentication → Providers → Google | Secret: **ja** |
| Project URL + publishable/anon key | `admin/js/config.js`, `assets/js/site-content.js` | Nei (beskyttet av RLS) |
| Service role key, databasepassord | Bare i Supabase-dashbordet / passordbehandler | **Ja – aldri i kode** |

---

## 7. Sikkerhet – hva som er gjort, og begrensninger

**Gjort og testet**
* Google OAuth via Supabase Auth med PKCE; ukjente kontoer avvises av auth-hook *og* av databasen.
* Rolle- og tilgangskontroll i databasen (RLS + kontrollerte funksjoner), testet mot ekte PostgreSQL
  (`tests/db`) – inkludert forsøk på å gjøre seg selv til superbruker og å skrive publiseringsfelt direkte.
* Revisjonslogg for innlogging (vellykket og avvist), tilgangsendringer, kunngjøringer, publisering,
  oversettelse og kalender – med hvem, hva, når, objekt og verdier før/etter. Loggen kan ikke endres eller
  slettes, heller ikke av databaseeieren. Ingen tokens eller hemmeligheter logges.
* XSS: innhold lagres som validert JSON (sjekket både i nettleseren og i databasen), vises bare med
  `textContent`/`createElement`; titler i nettsidens timetabell HTML-escapes. Adminpanelet har en streng CSP.
* SQL-injeksjon: ingen dynamisk SQL; alt går via parametriserte PostgREST-kall og funksjoner.
* CSRF: API-kallene bruker Bearer-token i en header, ikke informasjonskapsler, så CSRF gjelder ikke.
* Rate limiting: 60 oversettelser per ansatt per time; Supabase Auth har egne grenser for innlogging.
  Passord/brute force håndteres av Google – **anbefal totrinnsbekreftelse på alle Google-kontoer**.
* Økter: tokens ligger i `sessionStorage` (borte når fanen lukkes), fornyes automatisk, utlogging etter
  30 min uten aktivitet, «Logg ut på alle enheter» i Innstillinger.
* Ingen tredjepartsbiblioteker i nettleseren eller Edge Function – ingenting å sjekke for sårbarheter utover
  Supabase/Google selv.

**Begrensninger (på grunn av GitHub Pages)**
* **HttpOnly-informasjonskapsler er ikke mulig**: det finnes ingen server på `flattumlegesenter.com` som kan
  sette dem. Innloggingstoken ligger derfor i `sessionStorage`, beskyttet av CSP og kort levetid. Ønsker dere
  HttpOnly, må `/admin` serveres via en server/edge på samme domene (f.eks. Cloudflare Pages + Workers som
  «backend for frontend»).
* **Sikkerhetshoder** (`frame-ancestors`, HSTS m.m.) kan ikke settes på GitHub Pages. CSP settes via
  `<meta>`, og panelet nekter å kjøre i en ramme. Bruk «Enforce HTTPS».
* **Bilder** i kunngjøringer er offentlige så snart de er lastet opp (også i utkast). Last aldri opp
  bilder av pasienter eller sensitive dokumenter.

---

## 8. Tester

```bash
npm test                # alt
npm run test:db         # trenger lokal PostgreSQL 15+ (PGHOST/PGPORT/PGUSER)
npm run test:unit
npm run test:e2e        # trenger Chrome og Playwright (CHROME_PATH / PLAYWRIGHT_PATH)
```
