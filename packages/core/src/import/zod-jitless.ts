/**
 * Zod checks whether it may speed itself up with generated code by calling
 * Function('') when a schema is created. In the admin's browser pages the
 * Trusted Types policy blocks that (correctly), so the browser logs a
 * security-policy violation and Zod falls back anyway. This turns the check
 * off. It must run before any schema is created, so `./index.ts` imports it
 * first (module order is kept in the bundle). On Workers it changes nothing:
 * Zod already skips the check there.
 */
import { z } from 'zod';

z.config({ jitless: true });
