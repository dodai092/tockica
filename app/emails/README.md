# Login emails (Supabase Auth)

Three templates to paste into Supabase, under Authentication, Email Templates. The Croatian wording is proposed and
waits for Dunia's approval. Booking mail is not here: it comes from `prototype/src/mails.js`.

Each mail is English when the link was asked for on `/en/prijava`, and Croatian otherwise. Staff links come back to
`/osoblje`, so they are Croatian.

## Before pasting

1. Replace `SITE_ADDRESS` in every subject and body with the site's main address, the one Netlify sets as `URL`:
   `https://`, no slash at the end. It must match exactly, or English visitors get Croatian mail.
2. Add these to the allowed list under Authentication, URL Configuration, with the same address: `/prijava`,
   `/en/prijava` and `/osoblje`. Without them Supabase sends people to its Site URL.
3. Set up your own mail sender first. A free project created after 3 June 2026 cannot edit templates while it uses
   Supabase's built-in sender, and that sender mails only the project's team members.

## Check with test mails

These templates have not been rendered by Supabase yet. For each one, ask from `/prijava` and from `/en/prijava`, and
check the subject, the text and where the link lands.

### Confirm signup

Body: `confirm-signup.html`

Subject:

```
{{ if eq .RedirectTo "SITE_ADDRESS/en/prijava" }}Confirm your email{{ else }}Potvrdi email{{ end }}
```

### Magic link or OTP

Body: `magic-link.html`

Subject:

```
{{ if eq .RedirectTo "SITE_ADDRESS/en/prijava" }}Your link to continue{{ else }}Tvoja poveznica za nastavak{{ end }}
```

### Reset password

Body: `reset-password.html`

Subject:

```
{{ if eq .RedirectTo "SITE_ADDRESS/en/prijava" }}Choose a new password{{ else }}Odaberi novu lozinku{{ end }}
```
