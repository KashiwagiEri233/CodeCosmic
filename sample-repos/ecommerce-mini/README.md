# Ecommerce Mini

A minimal TypeScript backend example demonstrating API routing, authentication, user lookup, and database persistence.

## Flow
1. `src/api/routes.ts` receives login and profile requests.
2. `src/services/auth.ts` verifies credentials via `src/services/user.ts`.
3. `src/services/user.ts` queries `src/db/client.ts`.
