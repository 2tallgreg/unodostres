# Security Policy

Uno Dos Tres is shared as self-hostable code. Each deployment operator is
responsible for their own database, environment variables, auth settings, and
traffic controls.

## Supported Versions

Security fixes are intended for the `main` branch.

## Reporting a Vulnerability

Please report suspected vulnerabilities through GitHub's private vulnerability
reporting for this repository if it is enabled.

If private reporting is not available, open a GitHub issue with a high-level
description and avoid posting secrets, database URLs, session cookies, or
step-by-step exploit details in public.

## Deployment Notes

Before running a public internet-facing instance, consider adding:

- rate limiting for signup, login, and sync endpoints
- email verification or invite-token sharing
- monitoring for database/function usage spikes
- security headers appropriate for your deployment
- a strong, unique `AUTH_SECRET`

Do not reuse secrets from local development in production.
