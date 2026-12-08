-- Hosted projects start with broader defaults than the local stack, so there the
-- earlier migrations left service_role with privileges nothing here uses. Bring
-- both to the same, narrower state. A no-op locally.
--
-- service_role keeps what 0003 granted on tables (tests and server-side
-- maintenance use it). It never needs to call our functions or write to views.

revoke all on all functions in schema public from service_role;
revoke insert, update, delete on
  public.v_account_balances, public.v_counterparty_balances, public.v_cashbook_year_summary
from service_role;

alter default privileges for role postgres in schema public
  revoke all on tables from service_role;
alter default privileges for role postgres in schema public
  grant truncate, references, trigger, maintain on tables to service_role;
alter default privileges for role postgres in schema public
  revoke all on sequences from service_role;
alter default privileges for role postgres in schema public
  grant update on sequences to service_role;
alter default privileges for role postgres in schema public
  revoke all on functions from service_role;
