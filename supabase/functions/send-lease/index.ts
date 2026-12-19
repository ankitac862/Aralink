/**
 * Supabase Edge Function: Send Lease to Tenant
 *
 * Sends the generated/uploaded (unsigned) lease document to the tenant via:
 * - Email (PDF attached + download link). The tenant signs it outside the app and
 *   replies to the email with the signed copy; reply-to is the landlord's email.
 * - In-app notification
 * - Push notification
 *
 * The landlord then uploads the signed copy from the lease screen to finalize it.
 *
 * Updates lease status to 'sent'
 */

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0';

interface SendLeaseRequest {
  leaseId: string;
  tenantEmail?: string;
  recipientUserId?: string;
  propertyId?: string;
  applicationId?: string;
  tenantId?: string;
  sendEmail?: boolean;
  sendNotification?: boolean;
  message?: string;
  leaseUpdatedResign?: boolean;
}

interface SendLeaseResponse {
  success: boolean;
  status?: string;
  emailSent?: boolean;
  emailWarning?: string;
  notificationSent?: boolean;
  error?: string;
}

const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const supabase = createClient(supabaseUrl, supabaseServiceKey);

// Same provider as send-tenant-invitation (Resend). The older generic service is kept as a fallback.
const resendApiKey = Deno.env.get('RESEND_API_KEY');
const emailServiceUrl = Deno.env.get('EMAIL_SERVICE_URL');
const emailApiKey = Deno.env.get('EMAIL_API_KEY');
// Must be on a domain verified in Resend (aaralink.ca).
const fromEmail = Deno.env.get('FROM_EMAIL') || 'Aaralink <noreply@aaralink.ca>';

function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildLeaseEmailHtml(p: {
  tenantName: string;
  landlordName: string;
  landlordEmail: string | null;
  propertyAddress: string;
  documentUrl: string;
  customMessage?: string;
  isUpdatedLeaseResign?: boolean;
}): string {
  const tenantName = escapeHtml(p.tenantName || 'Tenant');
  const landlordName = escapeHtml(p.landlordName);
  const address = escapeHtml(p.propertyAddress);
  const landlordEmail = p.landlordEmail ? escapeHtml(p.landlordEmail) : null;
  const returnTo = landlordEmail
    ? `reply to this email (it goes to ${landlordName} at <a href="mailto:${landlordEmail}" style="color:#2A64F5;">${landlordEmail}</a>)`
    : `send it to ${landlordName}`;

  return `<!DOCTYPE html>
<html>
  <head><meta charset="utf-8"><title>${p.isUpdatedLeaseResign ? 'Updated lease' : 'Your lease agreement'}</title></head>
  <body style="margin:0;background:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f2937;line-height:1.6;">
    <div style="max-width:600px;margin:0 auto;padding:24px;">
      <div style="background:#2A64F5;color:#ffffff;padding:20px 24px;border-radius:10px 10px 0 0;">
        <h1 style="margin:0;font-size:22px;">${p.isUpdatedLeaseResign ? 'Updated lease — please review and sign' : 'Your lease is ready to sign'}</h1>
      </div>
      <div style="background:#ffffff;padding:24px;border-radius:0 0 10px 10px;">
        <p>Hello ${tenantName},</p>
        <p>${p.isUpdatedLeaseResign ? `${landlordName} has updated your lease agreement.` : `${landlordName} has sent you a lease agreement.`}</p>
        <div style="background:#f0f4ff;border-left:4px solid #2A64F5;padding:12px 16px;border-radius:6px;margin:16px 0;">
          <strong>Property:</strong> ${address}
        </div>
        ${p.customMessage ? `<p><strong>Message from ${landlordName}:</strong> ${escapeHtml(p.customMessage)}</p>` : ''}
        <p style="margin-top:20px;"><strong>How to complete your lease</strong></p>
        <ol style="padding-left:20px;margin:8px 0 16px;">
          <li>Open the lease (attached to this email, or use the button below) and read it carefully.</li>
          <li>Sign it — print and sign by hand, or sign with a PDF app.</li>
          <li>Send the signed copy back: ${returnTo} with the signed PDF attached.</li>
          <li>Your landlord will upload the signed lease to Aaralink, and you'll be notified when it's complete.</li>
        </ol>
        <div style="text-align:center;margin:24px 0;">
          <a href="${p.documentUrl}" style="display:inline-block;background:#2A64F5;color:#ffffff;padding:12px 28px;text-decoration:none;border-radius:6px;font-weight:600;">Download lease (PDF)</a>
        </div>
        <p style="font-size:13px;color:#6b7280;">You can also view this lease in the Aaralink app. If you have questions about the terms, contact your landlord before signing.</p>
      </div>
      <p style="text-align:center;font-size:12px;color:#9ca3af;margin-top:16px;">Sent via Aaralink Property Management</p>
    </div>
  </body>
</html>`;
}

async function sendEmailNotification(
  tenantEmail: string,
  tenantName: string,
  landlordName: string,
  landlordEmail: string | null,
  propertyAddress: string,
  documentUrl: string,
  customMessage?: string,
  opts?: { isUpdatedLeaseResign?: boolean }
): Promise<{ sent: boolean; warning?: string }> {
  const subject = opts?.isUpdatedLeaseResign
    ? `Updated lease — please review and sign - ${propertyAddress}`
    : `Your lease is ready to sign - ${propertyAddress}`;
  const html = buildLeaseEmailHtml({
    tenantName,
    landlordName,
    landlordEmail,
    propertyAddress,
    documentUrl,
    customMessage,
    isUpdatedLeaseResign: opts?.isUpdatedLeaseResign,
  });

  try {
    if (resendApiKey) {
      const send = (withAttachment: boolean) =>
        fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${resendApiKey}` },
          body: JSON.stringify({
            from: fromEmail,
            to: tenantEmail,
            subject,
            html,
            // Tenant replies with the signed copy straight to the landlord.
            ...(landlordEmail ? { reply_to: landlordEmail } : {}),
            ...(withAttachment ? { attachments: [{ filename: 'Lease.pdf', path: documentUrl }] } : {}),
          }),
        });

      let response = await send(true);
      if (!response.ok) {
        // The attachment is fetched by Resend from the signed URL; if that fails, still send the link.
        console.warn('Lease email with attachment failed, retrying without attachment:', await response.text());
        response = await send(false);
      }
      if (!response.ok) {
        const errText = await response.text();
        console.error('Resend email send error:', errText);
        return { sent: false, warning: 'Email provider rejected the send. Check RESEND_API_KEY, FROM_EMAIL and domain verification.' };
      }
      return { sent: true };
    }

    if (emailServiceUrl && emailApiKey) {
      const response = await fetch(emailServiceUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${emailApiKey}` },
        body: JSON.stringify({
          from: fromEmail,
          to: tenantEmail,
          subject,
          html,
          ...(landlordEmail ? { reply_to: landlordEmail } : {}),
        }),
      });
      if (!response.ok) { console.error('Email send error:', await response.text()); return { sent: false, warning: 'Email service rejected the send.' }; }
      return { sent: true };
    }

    console.log('Email service not configured');
    return { sent: false, warning: 'Email is not configured (RESEND_API_KEY missing on the Edge Function).' };
  } catch (error) {
    console.error('Error sending email:', error);
    return { sent: false, warning: 'Email could not be sent.' };
  }
}

async function createInAppNotification(
  tenantId: string,
  leaseId: string,
  landlordName: string,
  propertyAddress: string,
  opts?: { isUpdatedLeaseResign?: boolean }
): Promise<boolean> {
  try {
    const title = opts?.isUpdatedLeaseResign ? 'Lease updated — please sign' : 'Your lease is ready to sign';
    const message = opts?.isUpdatedLeaseResign
      ? `${landlordName} updated the lease for ${propertyAddress}. Download it, sign it, and email the signed copy back to your landlord.`
      : `${landlordName} sent you the lease for ${propertyAddress}. Download it, sign it, and email the signed copy back to your landlord.`;

    const { error } = await supabase.from('notifications').insert({
      user_id: tenantId,
      type: 'lease_received',
      title,
      message,
      data: { lease_id: leaseId, leaseId, action: 'view_lease', lease_updated_resign: opts?.isUpdatedLeaseResign === true },
      is_read: false,
      created_at: new Date().toISOString(),
    });

    if (error) {
      if (error.code === 'PGRST205') { console.log('Notifications table not set up'); return true; }
      console.error('Error creating notification:', error);
      return false;
    }

    // Push notification to tenant's devices
    try {
      await fetch(`${supabaseUrl}/functions/v1/send-push-notification`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${supabaseServiceKey}` },
        body: JSON.stringify({
          userId: tenantId,
          title,
          body: message,
          data: { type: 'lease_received', leaseId, lease_updated_resign: opts?.isUpdatedLeaseResign === true },
        }),
      });
      console.log('✅ Push notification queued for tenant');
    } catch (pushError) {
      console.error('⚠️ Push notification failed (non-fatal):', pushError);
    }

    return true;
  } catch (error) {
    console.error('Error creating notification:', error);
    return false;
  }
}

/** The lease's landlord, the property's owner, or the property's active property manager. */
async function canManageLease(
  lease: { user_id?: string | null; property_id?: string | null },
  userId: string
): Promise<boolean> {
  if (lease.user_id === userId) return true;
  if (!lease.property_id) return false;
  const { data: property } = await supabase.from('properties').select('user_id').eq('id', lease.property_id).maybeSingle();
  if (property?.user_id === userId) return true;
  const { data: managerLink } = await supabase
    .from('property_collaborators')
    .select('property_id')
    .eq('property_id', lease.property_id)
    .eq('manager_id', userId)
    .eq('status', 'active')
    .limit(1)
    .maybeSingle();
  return !!managerLink;
}

serve(async (req) => {
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  };

  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return new Response(JSON.stringify({ success: false, error: 'Missing authorization header' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

    const token = authHeader.replace('Bearer ', '');
    const { data: { user }, error: authError } = await supabase.auth.getUser(token);
    if (authError || !user) return new Response(JSON.stringify({ success: false, error: 'Invalid authorization token' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

    const body: SendLeaseRequest = await req.json();
    const { leaseId, tenantEmail: overrideEmail, recipientUserId: overrideRecipientUserId, propertyId, applicationId, tenantId, sendEmail = true, sendNotification = true, message, leaseUpdatedResign: leaseUpdatedResignBody } = body;

    if (!leaseId) return new Response(JSON.stringify({ success: false, error: 'Missing leaseId' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

    const { data: directLease, error: leaseError } = await supabase.from('leases').select('*, properties(address1, city, state, zip_code)').eq('id', leaseId).single();
    let lease = directLease as any;

    if (!lease || leaseError) {
      let fallbackQuery = supabase.from('leases').select('*, properties(address1, city, state, zip_code)').order('updated_at', { ascending: false }).limit(10);
      if (applicationId) fallbackQuery = fallbackQuery.eq('application_id', applicationId);
      else if (tenantId) fallbackQuery = fallbackQuery.eq('tenant_id', tenantId);
      else if (propertyId) fallbackQuery = fallbackQuery.eq('property_id', propertyId);
      const { data: fallbackLeases, error: fallbackError } = await fallbackQuery;
      if (!fallbackError && fallbackLeases && fallbackLeases.length > 0) {
        lease = fallbackLeases.find((item: any) => !!item.document_url) || fallbackLeases[0];
      }
    }

    if (!lease) return new Response(JSON.stringify({ success: false, error: 'Lease not found' }), { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

    // Ownership check must happen before anything on the lease is modified below.
    if (!(await canManageLease(lease, user.id))) return new Response(JSON.stringify({ success: false, error: 'Unauthorized to send this lease' }), { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    if (!lease.document_url) return new Response(JSON.stringify({ success: false, error: 'Lease has no document. Generate or upload a document first.' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

    let recipientEmail = overrideEmail;
    let recipientName = 'Tenant';
    let recipientId: string | null = overrideRecipientUserId || null;

    let finalTargetEmail = overrideEmail || (lease.form_data?.tenantEmails?.length ? lease.form_data.tenantEmails.find((e: string) => e?.trim()) : null) || null;

    if (!finalTargetEmail && lease.application_id) {
      const { data: a } = await supabase.from('applications').select('applicant_email, applicant_name, user_id').eq('id', lease.application_id).maybeSingle();
      if (a?.applicant_email) { finalTargetEmail = a.applicant_email; if (!recipientId && a.user_id) recipientId = a.user_id; if (a.applicant_name) recipientName = a.applicant_name; }
    }

    if (!finalTargetEmail && lease.tenant_id) {
      const { data: t } = await supabase.from('tenants').select('email, user_id, first_name, last_name').eq('id', lease.tenant_id).maybeSingle();
      if (t?.email) { finalTargetEmail = t.email; if (!recipientId && t.user_id) recipientId = t.user_id; recipientName = `${t.first_name || ''} ${t.last_name || ''}`.trim() || 'Tenant'; }
    }

    if (!finalTargetEmail) return new Response(JSON.stringify({ success: false, error: 'No recipient email found. Please provide an email address.' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

    recipientEmail = finalTargetEmail;
    let updatesToLease: any = {};

    const { data: tenantFound } = await supabase.from('tenants').select('id, first_name, last_name, user_id').eq('email', finalTargetEmail).order('created_at', { ascending: false }).limit(1).maybeSingle();
    const { data: applicantFound } = await supabase.from('applications').select('id, applicant_name, user_id').eq('applicant_email', finalTargetEmail).order('created_at', { ascending: false }).limit(1).maybeSingle();

    if (lease.application_id) {
      const { data: leaseApp } = await supabase.from('applications').select('id, applicant_name, user_id').eq('id', lease.application_id).maybeSingle();
      if (leaseApp) { updatesToLease.application_id = leaseApp.id; lease.application_id = leaseApp.id; recipientId = leaseApp.user_id ?? recipientId; recipientName = leaseApp.applicant_name || recipientName; }
    } else if (applicantFound) {
      updatesToLease.application_id = applicantFound.id; lease.application_id = applicantFound.id; recipientId = applicantFound.user_id ?? recipientId; recipientName = applicantFound.applicant_name || recipientName;
    }

    if (tenantFound) { updatesToLease.tenant_id = tenantFound.id; lease.tenant_id = tenantFound.id; recipientId = tenantFound.user_id ?? recipientId; recipientName = `${tenantFound.first_name || ''} ${tenantFound.last_name || ''}`.trim() || recipientName; }

    if (!tenantFound && !applicantFound && !lease.application_id) {
      const inviteToken = crypto.randomUUID();
      await supabase.from('tenant_invitations').insert({ email: finalTargetEmail, property_id: lease.property_id || propertyId, lease_id: lease.id, tenant_name: lease.form_data?.tenantNames?.[0] || 'Prospective Tenant', status: 'pending', token: inviteToken });
      recipientName = lease.form_data?.tenantNames?.[0] || 'Applicant';
      const { data: profileByEmail } = await supabase.from('profiles').select('id').eq('email', finalTargetEmail).maybeSingle();
      if (profileByEmail?.id) recipientId = profileByEmail.id;
    }

    if (Object.keys(updatesToLease).length > 0) await supabase.from('leases').update(updatesToLease).eq('id', lease.id);

    const property = lease.properties;
    const propertyAddress = property ? `${property.address1}, ${property.city}, ${property.state} ${property.zip_code}` : 'Property Address';

    const { data: landlordProfile } = await supabase.from('profiles').select('full_name, email').eq('id', user.id).single();
    const landlordName = landlordProfile?.full_name || 'Your Landlord';
    const landlordEmail = landlordProfile?.email || user.email || null;

    const formData = (lease.form_data && typeof lease.form_data === 'object' ? lease.form_data : {}) as Record<string, unknown>;
    const isUpdatedLeaseResign = leaseUpdatedResignBody === true || formData._resignAfterEdit === true;

    let emailSent = false;
    let emailWarning: string | undefined;
    let notificationSent = false;

    if (sendEmail && recipientEmail) {
      const emailResult = await sendEmailNotification(recipientEmail, recipientName, landlordName, landlordEmail, propertyAddress, lease.document_url, message, { isUpdatedLeaseResign });
      emailSent = emailResult.sent;
      emailWarning = emailResult.warning;
    }

    if (sendNotification && recipientId) {
      notificationSent = await createInAppNotification(recipientId, lease.id, landlordName, propertyAddress, { isUpdatedLeaseResign });
    }

    const clearedForm = { ...formData };
    if ('_resignAfterEdit' in clearedForm) delete clearedForm._resignAfterEdit;

    const { error: updateError } = await supabase.from('leases').update({ status: 'sent', updated_at: new Date().toISOString(), ...('_resignAfterEdit' in formData ? { form_data: clearedForm } : {}) }).eq('id', lease.id);
    if (updateError) console.error('Error updating lease status:', updateError);

    return new Response(JSON.stringify({ success: true, status: 'sent', emailSent, emailWarning, notificationSent } as SendLeaseResponse), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  } catch (error) {
    console.error('Unexpected error:', error);
    return new Response(JSON.stringify({ success: false, error: error instanceof Error ? error.message : 'Unexpected error occurred' }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
});
