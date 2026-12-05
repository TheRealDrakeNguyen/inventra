# Google sign-in setup

The app's Google button uses Supabase Auth. Configure Google and Supabase before using it:

1. In Google Cloud, configure the Google Auth Platform consent screen and create a **Web application** OAuth client.
2. Add `https://therealdrakenguyen.github.io` as an authorized JavaScript origin. For local development, add the exact local origin you use, such as `http://127.0.0.1:5500`.
3. Add `https://lqbhaywypsmgklgxnwxl.supabase.co/auth/v1/callback` as an authorized redirect URI in the Google OAuth client.
4. In Supabase Authentication's Google provider settings, enable Google and enter the OAuth client ID and client secret. Keep the client secret in Supabase, never in the app or repository.
5. In Supabase Authentication URL configuration, allow `https://therealdrakenguyen.github.io/inventra/` as a redirect URL. Add the exact local app URL used for development, such as `http://127.0.0.1:5500/docs/`.
6. If the Google OAuth consent screen is in testing mode, add the Google accounts that should be able to sign in as test users.

Google sign-in returns to the app root. Confirm that an existing account is linked to the intended Google identity before using it with production inventory data; creating a different Supabase account will have a separate inventory.

See [Supabase's Google sign-in guide](https://supabase.com/docs/guides/auth/social-sign-in/auth-google) for current provider setup instructions.
