# RedditLite

> [!IMPORTANT]
> From 29 May, this site is not functioning because Reddit is deprecating unauthenticated JSON access and shutting down unauthenticated JSON endpoints to protect communities from scrapers and platform abuse.

<img width="1916" alt="image" src="https://github.com/user-attachments/assets/2215f9c8-b4fe-418d-ad54-23fda64651e5">

This is a minimalist Reddit client provides a clean and simple user interface, for a more streamlined browsing experience.

Try it out [here](https://reddit-lite.pages.dev/r/singapore)

## Metafy previews

Metafy requests are disabled by default. External links still work, and hover cards show basic link details.

Set `VITE_METAFY_ENABLED=true` in `.env.local` and restart Vite to enable Metafy locally. For a hosted build, set the variable in the build environment and redeploy. Remove the variable or set it to `false` and rebuild to disable requests again.
