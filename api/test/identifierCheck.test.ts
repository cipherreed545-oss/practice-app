// Security review F3: finding the patient's recorded name or phone number in a visit's text.
// Dummy names and numbers only.
import { describe, expect, it } from 'vitest';
import { findIdentifiers } from '../src/identifierCheck.ts';

const who = { fullName: 'Smt. Dummyrani Testkar', phone: '+91 98000 12345' };
const visit = (data: Record<string, unknown>, sourceText: string | null = null) => ({ data, sourceText });

describe('findIdentifiers', () => {
  it('finds a name word anywhere in the form, ignoring capitals', () => {
    expect(findIdentifiers(who, visit({ complaints: { notes: 'seen with TESTKAR family' } }))).toEqual(['complaints.notes']);
  });

  it('matches whole words only', () => {
    expect(findIdentifiers({ fullName: 'Ram Dummy', phone: null }, visit({ complaints: { notes: 'Ramesh came; dummyish' } }))).toEqual([]);
    expect(findIdentifiers({ fullName: 'Ram Dummy', phone: null }, visit({ complaints: { notes: 'with Ram.' } }))).toEqual(['complaints.notes']);
  });

  it('ignores titles and words shorter than three letters', () => {
    expect(findIdentifiers({ fullName: 'Dr. A. B. Smt', phone: null }, visit({ complaints: { notes: 'Dr A B smt' } }))).toEqual([]);
  });

  it('finds a Devanagari name in Devanagari text, but not across scripts', () => {
    const marathi = { fullName: 'डमी टेस्टकर', phone: null };
    expect(findIdentifiers(marathi, visit({ complaints: { notes: 'टेस्टकर यांचा मुलगा' } }))).toEqual(['complaints.notes']);
    expect(findIdentifiers(marathi, visit({ complaints: { notes: 'टेस्टकरांचा' } }))).toEqual([]);   // part of a longer word
    expect(findIdentifiers(marathi, visit({ complaints: { notes: 'Testkar' } }))).toEqual([]);       // known limit
  });

  it('finds the phone number with or without spaces, dashes or the country code', () => {
    for (const text of ['call 9800012345', 'ph 98000-12345', 'ph 98000 12345', '+91 98000 12345']) {
      expect(findIdentifiers(who, visit({ advice: { advice_notes: text } })), text).toEqual(['advice.advice_notes']);
    }
    expect(findIdentifiers(who, visit({ advice: { advice_notes: 'dose 1-1-1, 12345' } }))).toEqual([]);
    expect(findIdentifiers(who, visit({ advice: { advice_notes: '198000123456' } }))).toEqual([]);   // inside a longer number
  });

  it('ignores a phone with too few digits to be meaningful', () => {
    expect(findIdentifiers({ fullName: null, phone: 'DUMMY-PHONE' }, visit({ complaints: { notes: 'anything' } }))).toEqual([]);
  });

  it('reports table columns without row numbers, once each, and the original text', () => {
    const data = { complaints: { items: [{ complaint: 'cough' }, { complaint: 'Testkar fever' }, { complaint: 'testkar again' }] } };
    expect(findIdentifiers(who, visit(data, 'Dummyrani c/o cough'))).toEqual(['source_text', 'complaints.items.complaint']);
  });

  it('skips the copies of the visit details and reports nothing without a recorded identity', () => {
    expect(findIdentifiers({ fullName: 'P001 Dummy', phone: null }, visit({ patient_id: 'P001', visit_type: 'Dummy' }))).toEqual([]);
    expect(findIdentifiers(null, visit({ complaints: { notes: 'Testkar' } }, 'Testkar'))).toEqual([]);
    expect(findIdentifiers({ fullName: null, phone: null }, visit({ complaints: { notes: 'Testkar' } }))).toEqual([]);
  });
});
