-- 013: rooms, seller and the first class day (docs/superpowers/plans/2026-12-01-credits-owner-and-stripe.md, ADR 0009).

-- Credits belong to a room, so a spin pack cannot pay for pilates and the other way round.
alter table lots add column room text not null default 'spin' check (room in ('spin', 'pilates'));
alter table packs add column room text not null default 'spin' check (room in ('spin', 'pilates'));

-- Who gets the money. The pilates trainer joins this list with her own Stripe account.
alter table orders add column seller text not null default 'tockica' check (seller in ('tockica'));

-- A pack bought before this studio day counts its validity from it.
alter table settings add column first_class_on date not null default '2027-01-07';

-- Točkica no longer works with Multisport (Antun, 2026-12-01).
alter table accounts drop column multisport_tag;
alter table packs drop column multisport_price_cents;
