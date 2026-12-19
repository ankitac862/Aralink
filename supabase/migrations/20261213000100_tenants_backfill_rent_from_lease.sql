-- Applicants converted to tenants got no rent_amount (convertApplicantToTenant did not copy it),
-- so tenant screens show "Monthly Rent: N/A". Fill rent_amount from the tenant's most recent
-- lease (form_data.baseRent). Only touches tenants whose rent_amount is still empty.
update public.tenants t
set rent_amount = src.base_rent,
    updated_at = now()
from (
  select distinct on (l.tenant_id)
         l.tenant_id,
         (l.form_data->>'baseRent')::numeric as base_rent
  from public.leases l
  where l.tenant_id is not null
    and (l.form_data->>'baseRent') ~ '^[0-9]+(\.[0-9]+)?$'
  order by l.tenant_id, l.updated_at desc
) src
where src.tenant_id = t.id
  and t.rent_amount is null
  and src.base_rent > 0;
