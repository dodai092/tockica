import { newId } from './model.js';
import { studioTime } from './time.js';
import { isBookable, descriptorLine } from './schedule.js';
import { spendCredit, returnCredit, creditsEnabled, passCovers } from './ledger.js';
import { send } from './outbox.js';
import { confirmationMail, cancellationMail } from './mails.js';
import { needsWaiver, WaiverRequiredError } from './waiver.js';

const HOUR_MS = 60 * 60 * 1000;
const CANCEL_CUTOFF_MS = 6 * HOUR_MS;

export class BikeTakenError extends Error {
  constructor(bikeNo) {
    super(`Bike ${bikeNo} is already booked`);
    this.name = 'BikeTakenError';
  }
}

export class BikeOutOfRangeError extends Error {
  constructor(bikeNo) {
    super(`Bike ${bikeNo} does not exist`);
    this.name = 'BikeOutOfRangeError';
  }
}

export class NotBookableError extends Error {
  constructor(classId) {
    super(`Class ${classId} is not bookable now`);
    this.name = 'NotBookableError';
  }
}

export class BookingNotOpenError extends Error {
  constructor(opensOn) {
    super(`Booking opens on ${opensOn}`);
    this.name = 'BookingNotOpenError';
    this.opensOn = opensOn;
  }
}

export class NotFullError extends Error {
  constructor(classId) {
    super(`Class ${classId} still has free bikes`);
    this.name = 'NotFullError';
  }
}

export class AlreadyBookedError extends Error {
  constructor(classId) {
    super(`Account already has a bike in class ${classId}`);
    this.name = 'AlreadyBookedError';
  }
}

export class NotCancellableError extends Error {
  constructor(bookingId, why) {
    super(`Booking ${bookingId} cannot be cancelled: ${why}`);
    this.name = 'NotCancellableError';
  }
}

// A place is held until it is cancelled: booked, checked in and no-show all keep the bike (the same rule as the
// database's unique index and the public schedule).
const holdsPlace = (b) => b.status !== 'cancelled' && b.status !== 'late_cancel';

export function takenBikes(store, classId) {
  return store.bookings
    .filter((b) => b.classId === classId && holdsPlace(b))
    .map((b) => b.bikeNo)
    .sort((a, b) => a - b);
}

const hasBike = (store, classId, accountId) =>
  store.bookings.some((b) => b.classId === classId && b.accountId === accountId && holdsPlace(b));

export function bookBike(store, { classId, bikeNo, accountId, guestName = null, now }) {
  // The studio day booking opens, a setting. The schedule can be seen before it, a bike cannot be taken.
  const opensOn = store.settings.bookingOpensOn;
  if (opensOn && studioTime.localDate(now.toISOString()) < opensOn) throw new BookingNotOpenError(opensOn);
  const session = store.classes.find((c) => c.id === classId);
  if (!isBookable(session, now)) throw new NotBookableError(classId);
  if (needsWaiver(store, accountId)) throw new WaiverRequiredError(accountId);
  if (!Number.isInteger(bikeNo) || bikeNo < 1 || bikeNo > session.bikeCount) {
    throw new BikeOutOfRangeError(bikeNo);
  }
  // The app allows one bike per account in a class for now (Antun, 2026-11-25). Unset means no limit.
  if (store.settings.maxBikesPerClass === 1 && hasBike(store, classId, accountId)) throw new AlreadyBookedError(classId);
  if (takenBikes(store, classId).includes(bikeNo)) throw new BikeTakenError(bikeNo);

  // Spend last: a rejected booking must never cost a credit.
  const lot = creditsEnabled(store) && !passCovers(store, accountId, session.startsAt) ? spendCredit(store, accountId, now) : null;
  const booking = {
    id: newId('bk'),
    classId,
    bikeNo,
    accountId,
    guestName,
    status: 'booked',
    creditLotId: lot?.id ?? null,
    createdAt: now.toISOString(),
  };
  store.bookings.push(booking);
  // Getting a bike ends the wait for this class.
  store.waitlist = store.waitlist.filter((w) => !(w.classId === classId && w.accountId === accountId));
  const account = store.accounts.find((a) => a.id === accountId);
  if (account) send(store, confirmationMail(store, booking, session, account, cancelDeadline(session)), now);
  return booking;
}

export function cancelDeadline(session) {
  return new Date(Date.parse(session.startsAt) - CANCEL_CUTOFF_MS);
}

export function upcomingBookings(store, accountId, now) {
  return store.bookings
    .filter((b) => b.accountId === accountId && b.status === 'booked')
    .map((booking) => ({ booking, session: store.classes.find((c) => c.id === booking.classId) }))
    .filter(({ session }) => Date.parse(session.startsAt) > now.getTime())
    .sort((a, b) => a.session.startsAt.localeCompare(b.session.startsAt) || a.booking.bikeNo - b.booking.bikeNo);
}

function findBooking(store, bookingId) {
  return store.bookings.find((b) => b.id === bookingId);
}

// Cancelling 6 hours or more before the class returns the credit. Later is a late cancel.
export function cancelBooking(store, bookingId, now) {
  const booking = findBooking(store, bookingId);
  if (booking.status !== 'booked') throw new NotCancellableError(bookingId, `it is ${booking.status}`);
  const session = store.classes.find((c) => c.id === booking.classId);
  if (now.getTime() >= Date.parse(session.startsAt)) throw new NotCancellableError(bookingId, 'the class has started');

  if (Date.parse(session.startsAt) - now.getTime() >= CANCEL_CUTOFF_MS) {
    booking.status = 'cancelled';
    const lot = store.lots.find((l) => l.id === booking.creditLotId);
    if (lot) returnCredit(store, lot, now, store.settings.returnedCreditDays);
  } else {
    booking.status = 'late_cancel';
  }
  booking.cancelledAt = now.toISOString();
  const account = store.accounts.find((a) => a.id === booking.accountId);
  if (account) send(store, cancellationMail(booking, session, account, booking.status === 'cancelled', CANCEL_CUTOFF_MS / HOUR_MS), now);

  onBikeFreed(store, booking.classId, now, booking.accountId);
  return booking;
}

export function markNoShow(store, bookingId) {
  const booking = findBooking(store, bookingId);
  if (booking.status !== 'booked') throw new Error(`Booking ${bookingId} is ${booking.status}`);
  booking.status = 'no_show';
  return booking;
}

export function joinWaitlist(store, { classId, accountId, now }) {
  const session = store.classes.find((c) => c.id === classId);
  if (!session || !isBookable(session, now)) throw new NotBookableError(classId);
  if (takenBikes(store, classId).length < session.bikeCount) throw new NotFullError(classId);
  if (hasBike(store, classId, accountId)) throw new AlreadyBookedError(classId);

  const existing = store.waitlist.find((w) => w.classId === classId && w.accountId === accountId);
  if (existing) return existing;

  const entry = { id: newId('wl'), classId, accountId, createdAt: now.toISOString() };
  store.waitlist.push(entry);
  return entry;
}

export function leaveWaitlist(store, { classId, accountId }) {
  store.waitlist = store.waitlist.filter((w) => !(w.classId === classId && w.accountId === accountId));
}

// Mails everyone waiting for this class, except the person who freed the bike.
// Does not hold the bike for anyone.
export function onBikeFreed(store, classId, now, exceptAccountId = null) {
  const session = store.classes.find((c) => c.id === classId);
  return store.waitlist
    .filter((w) => w.classId === classId && w.accountId !== exceptAccountId)
    .map((w) => {
      const account = store.accounts.find((a) => a.id === w.accountId);
      return send(
        store,
        {
          to: account.email,
          subject: `Oslobodilo se mjesto: ${descriptorLine(session)}`,
          body: `Oslobodilo se mjesto na događaju ${descriptorLine(session)}. Tko prvi rezervira, dobiva bicikl.`,
        },
        now,
      );
    });
}

// Place in the queue for a full class, counting from 1 in joining order. Null if the account is not waiting.
export function waitlistPosition(store, classId, accountId) {
  const queue = store.waitlist
    .filter((w) => w.classId === classId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const index = queue.findIndex((w) => w.accountId === accountId);
  return index === -1 ? null : index + 1;
}
