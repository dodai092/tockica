// A class's day and time as the booking screens show them, in the studio's time zone: "sri, 13. 01. · 17:30".
import { STUDIO_ZONE } from './schedule-days.ts';

export function classDayTime(locale: string | undefined, iso: string): [day: string, time: string] {
  const day = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'numeric',
    timeZone: STUDIO_ZONE,
  });
  const time = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: STUDIO_ZONE,
  });
  const start = new Date(iso);
  return [day.format(start), time.format(start)];
}

export const classWhen = (locale: string | undefined, iso: string): string => classDayTime(locale, iso).join(' · ');
