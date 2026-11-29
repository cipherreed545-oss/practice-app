// A fresh practice_e2e database for each run: real migrations, dummy seed, current form version.
import { rmSync } from 'node:fs';
import { createTestDatabase } from '../api/test/globalSetup.ts';

export default function setup() {
  createTestDatabase('practice_e2e');
  rmSync('/tmp/practice-e2e-idp.json', { force: true });   // forget people invited in earlier runs
}
