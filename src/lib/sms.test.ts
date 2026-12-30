import { describe, expect, it } from 'vitest';
import {
  describeRule, displayPhone, whatsappLink, invoiceFieldsIn, isQuietHour, normalisePhone, parsePasted, parseSheet,
  plainText, renderSample, smsLength, unknownFieldsIn,
} from './sms';

describe('normalisePhone', () => {
  it('reads a Nigerian mobile however it is written', () => {
    for (const x of ['0803 123 4567', '+234 803 123 4567', '8031234567', '234(0)8031234567', '2348031234567', '00234-803-123-4567', 8031234567]) {
      expect(normalisePhone(x), String(x)).toBe('2348031234567');
    }
  });
  it('keeps a foreign number only with its + or 00', () => {
    expect(normalisePhone('+44 7911 123456')).toBe('447911123456');
    expect(normalisePhone('447911123456')).toBeNull();
  });
  it('takes the first number from a field that holds more', () => {
    expect(normalisePhone('0803 123 4567 (office)')).toBe('2348031234567');
    expect(normalisePhone('Tel: 08031234567 / 08055550000')).toBe('2348031234567');
  });
  it('refuses what a text cannot go to', () => {
    for (const x of ['', 'call me', '12345', '0803123456', '01 234 5678', '+234 1 234 5678', '08031234567890', null, undefined]) {
      expect(normalisePhone(x), String(x)).toBeNull();
    }
  });
  it('shows it back the way people read it', () => {
    expect(displayPhone('2348031234567')).toBe('0803 123 4567');
    expect(displayPhone('447911123456')).toBe('+447911123456');
    expect(displayPhone(null)).toBe('');
  });
});

describe('smsLength', () => {
  it('counts plain text at 160 a page, 153 once joined', () => {
    expect(smsLength('').pages).toBe(0);
    expect(smsLength('a'.repeat(160))).toMatchObject({ pages: 1, left: 0, unicode: false });
    expect(smsLength('a'.repeat(161))).toMatchObject({ pages: 2, left: 145 });
    expect(smsLength('a'.repeat(306)).pages).toBe(2);
    expect(smsLength('a'.repeat(307)).pages).toBe(3);
  });
  it('drops to 70 a page for anything outside the phone alphabet, and names it', () => {
    expect(smsLength('₦' + 'a'.repeat(69))).toMatchObject({ pages: 1, unicode: true, costly: ['₦'] });
    expect(smsLength('₦' + 'a'.repeat(70)).pages).toBe(2);
    expect(smsLength('Don’t “wait”').costly).toEqual(['’', '“', '”']);
  });
  it('counts what Termii calls special characters the same way', () => {
    for (const ch of [';', "'", '[', '{', '|', '~', '^', '\\', '€']) {
      expect(smsLength(ch + 'a'.repeat(69)), ch).toMatchObject({ pages: 1, unicode: true, costly: [ch] });
      expect(smsLength(ch + 'a'.repeat(70)).pages, ch).toBe(2);
    }
    expect(smsLength('See https://x.ng').costly).toEqual(['//']);
    expect(smsLength('Due 9/1: pay now,\nthank you. ' + 'a'.repeat(120))).toMatchObject({ pages: 1, unicode: false });
  });
  it('plainText removes what would make it costly', () => {
    const fixed = plainText('Don’t pay ₦5,000 — “soon”…');
    expect(fixed).toBe('Don\'t pay NGN 5,000 - "soon"...');
    // The apostrophe is still special to Termii; everything else is now plain.
    expect(smsLength(fixed).costly).toEqual(["'"]);
  });
});

describe('fields', () => {
  it('shows sample values in the preview and leaves strangers alone', () => {
    expect(renderSample('Dear {name}, { Balance } on {invoice_number}. {nope}')).toBe('Dear Obi Foods, NGN 107,500.00 on DSI-0042. {nope}');
  });
  it('knows which fields need an invoice', () => {
    expect(invoiceFieldsIn('Hi {name}').length).toBe(0);
    expect(invoiceFieldsIn('Hi {name}, {balance} due {DUE_DATE}').map((f) => f.key)).toEqual(['balance', 'due_date']);
  });
  it('spots a mistyped field', () => {
    expect(unknownFieldsIn('Hi {name}, {amount} and {first name}')).toEqual(['{amount}', '{first name}']);
    expect(unknownFieldsIn('Hi {Name}')).toEqual([]);
  });
});

describe('parsePasted', () => {
  it('reads one person to a line, name first or last or not at all', () => {
    const r = parsePasted('Obi Foods, 0803 123 4567\n08055550000\t Ada Events\n0701 000 0001\nBola Catering 0802 000 1111\n');
    expect(r.contacts).toEqual([
      { name: 'Obi Foods', phone: '2348031234567' },
      { name: 'Ada Events', phone: '2348055550000' },
      { name: null, phone: '2347010000001' },
      { name: 'Bola Catering', phone: '2348020001111' },
    ]);
    expect(r.invalid).toEqual([]);
  });
  it('reads a row of numbers', () => {
    expect(parsePasted('08031234567, 08055550000; 07010000001').contacts.map((c) => c.phone))
      .toEqual(['2348031234567', '2348055550000', '2347010000001']);
  });
  it('keeps a repeated number once and reports what it could not read', () => {
    const r = parsePasted('08031234567\n+234 803 123 4567, Obi\nnot a number\n0803');
    expect(r.contacts).toEqual([{ name: 'Obi', phone: '2348031234567' }]);
    expect(r.duplicates).toBe(1);
    expect(r.invalid).toEqual(['not a number', '0803']);
  });
});

describe('parseSheet', () => {
  it('finds the phone and name columns under a heading row', () => {
    const r = parseSheet([
      ['S/N', 'Customer name', 'Email', 'Phone no.'],
      [1, 'Obi Foods', 'obi@example.com', '0803 123 4567'],
      [2, 'Ada Events', '', 8055550000],
      [3, 'No Number', '', ''],
      [],
    ]);
    expect(r.phoneColumn).toBe(3);
    expect(r.nameColumn).toBe(1);
    expect(r.contacts).toEqual([{ name: 'Obi Foods', phone: '2348031234567' }, { name: 'Ada Events', phone: '2348055550000' }]);
  });
  it('works without a heading row', () => {
    const r = parseSheet([['08031234567', 'Obi'], ['08055550000', 'Ada']]);
    expect(r.contacts).toEqual([{ name: 'Obi', phone: '2348031234567' }, { name: 'Ada', phone: '2348055550000' }]);
  });
  it('says so when there is no phone column', () => {
    expect(parseSheet([['Name', 'Town'], ['Obi', 'Abuja']]).phoneColumn).toBe(-1);
  });
});

describe('whatsappLink', () => {
  it('opens the chat with the message typed in', () => {
    expect(whatsappLink('2348031234567', 'Dear Obi & Co,\nyou owe NGN 5,000?'))
      .toBe('https://wa.me/2348031234567?text=Dear%20Obi%20%26%20Co%2C%0Ayou%20owe%20NGN%205%2C000%3F');
  });
});

describe('time and rules', () => {
  it('knows the hours MTN holds promotional texts', () => {
    expect(isQuietHour(new Date('2026-12-29T20:30:00+01:00'))).toBe(true);
    expect(isQuietHour(new Date('2026-12-29T07:59:00+01:00'))).toBe(true);
    expect(isQuietHour(new Date('2026-12-29T08:00:00+01:00'))).toBe(false);
    expect(isQuietHour(new Date('2026-12-29T19:59:00+01:00'))).toBe(false);
  });
  it('describes a reminder rule in words', () => {
    expect(describeRule('before_due', 3)).toBe('3 days before payment is due');
    expect(describeRule('before_due', 0)).toBe('On the day payment is due');
    expect(describeRule('after_due', 1)).toBe('1 day after payment was due');
    expect(describeRule('before_event', 1)).toBe('The day before the event');
  });
});
