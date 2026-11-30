// Some tests need a class that can be booked. Before booking opens the normal build has none, so they are skipped and
// say why, and start running again on the opening day. To run them earlier, build with PUBLIC_BOOKING_OPENS_ON and
// PUBLIC_FIRST_CLASS_ON in the past, and set the same variables for the test run.
import { bookingOpensOn } from '../src/data/waitlist.ts';
import { studioDay } from '../src/lib/schedule-days.ts';

export const needsOpenBooking = {
  skip:
    !process.env.PUBLIC_BOOKING_OPENS_ON &&
    studioDay(new Date()) < bookingOpensOn &&
    `needs open booking, which starts on ${bookingOpensOn}`,
};
