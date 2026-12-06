import { createClient } from '@/utils/supabase/server';

export interface EmailTemplateData {
  order_id?: string;
  customer_name?: string;
  event_type: string;
  message: { title: string; body: string };
}

export function generateEmailHtml(data: EmailTemplateData) {
  const safeTitle = escapeHtml(data.message.title);
  const safeBody = escapeHtml(data.message.body);
  const safeOrder = data.order_id ? escapeHtml(data.order_id) : '';

  let actionButton = '';
  if (safeOrder) {
    // Note: Use absolute URL in real implementation, e.g., process.env.NEXT_PUBLIC_SITE_URL
    const orderLink = `/account/orders/${safeOrder}`;
    actionButton = `
      <div style="margin-top: 2rem;">
        <a href="${orderLink}" style="background-color: #000; color: #fff; padding: 10px 20px; text-decoration: none; border-radius: 4px; display: inline-block;">
          View Order Details
        </a>
      </div>
    `;
  }

  return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>${safeTitle}</title>
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; line-height: 1.6; color: #333; margin: 0; padding: 0; }
        .container { max-width: 600px; margin: 0 auto; padding: 20px; }
        .header { border-bottom: 1px solid #eee; padding-bottom: 20px; margin-bottom: 20px; }
        .footer { margin-top: 30px; padding-top: 20px; border-top: 1px solid #eee; font-size: 12px; color: #666; text-align: center; }
        h1 { font-size: 24px; margin-bottom: 10px; }
        p { margin: 0 0 15px 0; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="header">
          <h2>Alex Imitation</h2>
        </div>
        <div class="content">
          <h1>${safeTitle}</h1>
          <p>${safeBody}</p>
          ${safeOrder ? `<p><strong>Order Reference:</strong> #${safeOrder.split('-')[0]}</p>` : ''}
          ${actionButton}
        </div>
        <div class="footer">
          <p>&copy; ${new Date().getFullYear()} Alex Imitation. All rights reserved.</p>
        </div>
      </div>
    </body>
    </html>
  `;
}

export function generateEmailText(data: EmailTemplateData) {
  const safeTitle = data.message.title;
  const safeBody = data.message.body;
  const safeOrder = data.order_id ? data.order_id : '';

  let text = `Alex Imitation\n\n`;
  text += `${safeTitle}\n\n`;
  text += `${safeBody}\n\n`;

  if (safeOrder) {
    text += `Order Reference: #${safeOrder.split('-')[0]}\n\n`;
    text += `View your order details at: /account/orders/${safeOrder}\n\n`;
  }

  text += `\n--\nAlex Imitation`;
  return text;
}

function escapeHtml(unsafe: string) {
  return unsafe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

export async function processEmailOutbox(batchSize: number = 10) {
  // Durable outbox processing contract - no actual sending for now
  if (process.env.EMAIL_NOTIFICATIONS_ENABLED !== 'true') {
    return { success: true, message: 'Email notifications are disabled.', processed: 0 };
  }

  const supabase = await createClient();

  // 1. Fetch pending emails
  const { data: outbox, error } = await supabase
    .from('email_outbox')
    .select('*')
    .eq('status', 'pending')
    .or('next_retry_at.is.null,next_retry_at.lte.now()')
    .order('created_at', { ascending: true })
    .limit(batchSize);

  if (error) {
    console.error('Failed to fetch email outbox:', error);
    return { error: error.message };
  }

  if (!outbox || outbox.length === 0) {
    return { success: true, processed: 0 };
  }

  let processedCount = 0;

  // 2. Process each email
  for (const email of outbox) {
    try {
      // Prepare templates (this is just showing it works, we don't send)
      const html = generateEmailHtml({
        order_id: email.order_id,
        event_type: email.event_type,
        message: email.payload
      });
      const text = generateEmailText({
        order_id: email.order_id,
        event_type: email.event_type,
        message: email.payload
      });

      console.log(`Sending email for ${email.event_type}: ${text.substring(0, 50)}...`, html.length);

      // Dummy adapter: assume success
      const providerMessageId = `mock_id_${Date.now()}_${email.id}`;

      // Update outbox entry
      await supabase
        .from('email_outbox')
        .update({
          status: 'sent',
          provider_message_id: providerMessageId,
          updated_at: new Date().toISOString()
        })
        .eq('id', email.id);

      processedCount++;
    } catch (err: unknown) {
      console.error(`Failed to process email ${email.id}:`, err);
      const attempt = email.attempt_count + 1;
      const status = attempt >= 3 ? 'failed' : 'pending';
      const nextRetryAt = attempt >= 3 ? null : new Date(Date.now() + 1000 * 60 * 5 * attempt).toISOString(); // 5m, 10m
      const errorMessage = err instanceof Error ? err.message : 'Unknown error';

      await supabase
        .from('email_outbox')
        .update({
          status: status,
          attempt_count: attempt,
          next_retry_at: nextRetryAt,
          last_error: errorMessage,
          updated_at: new Date().toISOString()
        })
        .eq('id', email.id);
    }
  }

  return { success: true, processed: processedCount };
}
