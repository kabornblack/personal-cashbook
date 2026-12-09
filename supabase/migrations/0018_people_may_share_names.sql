-- Two people may share a name.
--
-- The unique index on (book_id, lower(name)) forced a bad choice whenever a person
-- added while offline had the same name as one the device had not heard of yet:
-- either merge two different people's ledgers, or drop the entry recorded for
-- them. Neither is acceptable, and two contacts can legitimately share a name.
--
-- The app now asks, from the people it already holds, whether a new name is
-- someone it knows, so a merge is only ever the user's choice. Nothing else in the
-- schema depends on the index: balances, accounts and entries all go by id.

drop index public.counterparties_book_name_key;
