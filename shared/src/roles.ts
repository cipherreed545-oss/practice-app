// Roles and what they allow. A person may hold several roles in a practice; they may do whatever any
// of their roles allows. The database enforces the same groups (migration 012): keep the two in step.

export const ROLES = [
  'admin',
  'practitioner',
  'visiting_practitioner',
  'data_entry',
  'front_desk',
  'therapist',
  'pharmacist',
] as const;

export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  practitioner: 'Practitioner',
  visiting_practitioner: 'Visiting practitioner',
  data_entry: 'Data entry',
  front_desk: 'Front desk',
  therapist: 'Therapist',
  pharmacist: 'Pharmacist',
};

/** Things the app lets people do, each allowed to a fixed group of roles. */
export type Ability =
  | 'clinical'          // read and enter visits, scans and their review history
  | 'identity'          // see and edit names, phone numbers and addresses
  | 'addPatients'       // register a new patient code
  | 'editVerified'      // change a visit after it was verified (it goes back to draft)
  | 'verify'            // verify a visit or send it back
  | 'reviewQueue'       // see the queue of visits waiting for verification
  | 'consent'           // record a patient's consent
  | 'restoreScans'      // unmark an identity page, restore a withdrawn page
  | 'manageMedicines'   // add, rename, retire medicines in the practice's list
  | 'seeSchedule'       // see the appointment calendar, leave and the queue (migration 016)
  | 'schedule'          // book, move, cancel and check in appointments; enter anyone's leave
  | 'startConsult'      // start a consultation from the queue (it opens a visit)
  | 'stock'             // see pharmacy stock, batches and their history
  | 'manageStock'       // receive and adjust stock, set reorder levels
  | 'dispense'          // see verified prescriptions (rows and patient code only) and dispense them
  | 'bill'              // see invoices, issue them and record payments (migration 050)
  | 'manageBilling'     // price list, branch GST details, credit notes, refunds, GST report
  | 'seeProgrammes'     // see panchakarma programmes, their sessions, consent and notes (migration 040)
  | 'planProgrammes'    // plan, book, cancel and stop programmes; record procedure consent
  | 'manageTemplates'   // add and retire programme templates
  | 'runSessions'       // start and finish therapy sessions and write session notes (therapists: their own)
  | 'admin';            // people, access log

const ABILITIES: Record<Ability, readonly Role[]> = {
  clinical: ['admin', 'practitioner', 'visiting_practitioner', 'data_entry'],
  identity: ['admin', 'practitioner', 'visiting_practitioner', 'front_desk'],
  addPatients: ['admin', 'practitioner', 'visiting_practitioner', 'data_entry', 'front_desk'],
  editVerified: ['admin', 'practitioner', 'visiting_practitioner'],
  verify: ['practitioner', 'visiting_practitioner'],
  reviewQueue: ['admin', 'practitioner', 'visiting_practitioner'],
  consent: ['admin', 'practitioner', 'visiting_practitioner'],
  restoreScans: ['admin', 'practitioner', 'visiting_practitioner'],
  manageMedicines: ['admin', 'practitioner'],
  seeSchedule: ['admin', 'practitioner', 'visiting_practitioner', 'front_desk', 'therapist'],
  schedule: ['admin', 'practitioner', 'visiting_practitioner', 'front_desk'],
  startConsult: ['admin', 'practitioner', 'visiting_practitioner'],
  stock: ['admin', 'practitioner', 'visiting_practitioner', 'pharmacist'],
  manageStock: ['admin', 'pharmacist'],
  dispense: ['admin', 'practitioner', 'visiting_practitioner', 'pharmacist'],
  bill: ['admin', 'practitioner', 'visiting_practitioner', 'front_desk', 'pharmacist'],
  manageBilling: ['admin'],
  seeProgrammes: ['admin', 'practitioner', 'visiting_practitioner', 'therapist'],
  planProgrammes: ['admin', 'practitioner', 'visiting_practitioner'],
  manageTemplates: ['admin', 'practitioner'],
  runSessions: ['admin', 'practitioner', 'visiting_practitioner', 'therapist'],
  admin: ['admin'],
};

/** Roles that allow this ability. */
export function rolesFor(ability: Ability): readonly Role[] {
  return ABILITIES[ability];
}

/** May someone holding these roles do this? */
export function can(roles: readonly Role[] | undefined | null, ability: Ability): boolean {
  return !!roles && roles.some((r) => ABILITIES[ability].includes(r));
}

/** Roles in a fixed order with their labels, for showing a person's roles. */
export function roleList(roles: readonly Role[]): string {
  return ROLES.filter((r) => roles.includes(r)).map((r) => ROLE_LABELS[r]).join(', ');
}
