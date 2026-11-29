// A fresh practice_e2e database for each run: real migrations, dummy seed, current form version.
import { createTestDatabase } from '../api/test/globalSetup.ts';

export default function setup() {
  createTestDatabase('practice_e2e');
}
