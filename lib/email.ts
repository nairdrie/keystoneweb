import { buildMemberEmailHtml, type EmailBranding } from '@/lib/membership/email-template';
import { resend } from '@/lib/email/resend';
import { buildOwnerReplyAddress } from '@/lib/email/threading';
import { buildOrderTrackingUrl } from '@/lib/email/order-tracking-url';
import { getOpsAdminEmailList } from '@/lib/ops/access';

interface EmailOverrides {
    subject?: string;
    heading?: string;
    subheading?: string;
    footerText?: string;
}

function buildEmailLogoHeader(opts: {
    logoUrl?: string;
    fallbackEmoji: string;
    fallbackBg: string;
    heading: string;
    subheading?: string;
}): string {
    const iconHtml = opts.logoUrl
        ? `<img src="${opts.logoUrl}" alt="" style="max-height:64px;max-width:200px;object-fit:contain;display:block;margin:0 auto;" />`
        : `<div style="width:48px;height:48px;background:${opts.fallbackBg};border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:24px;">${opts.fallbackEmoji}</div>`;
    return `
        <div style="text-align:center;padding:24px 0;">
            ${iconHtml}
            <h1 style="margin:12px 0 4px;font-size:22px;color:#111827;">${opts.heading}</h1>
            ${opts.subheading ? `<p style="margin:0;color:#6b7280;font-size:14px;">${opts.subheading}</p>` : ''}
        </div>`;
}

function buildEmailFooter(siteName?: string, overrideText?: string): string {
    const text = overrideText || `Powered by Keystone Web Design`;
    return `<p style="margin-top:8px;font-size:12px;color:#9ca3af;text-align:center;">${text}</p>`;
}

interface BookingEmailData {
    serviceName: string;
    selectedOptionName?: string;
    date: string;       // YYYY-MM-DD
    startTime: string;  // display format e.g. "9:00 AM"
    duration: number;
    priceCents: number;
    currency: string;
    customerName: string;
    customerEmail: string;
    customerPhone?: string;
    notes?: string;
    bookingId: string;
    paymentMethod: string;
    etransferEmail?: string;
    confirmationMessage?: string;
    cancelUrl?: string;
    dashboardUrl?: string;
    siteName?: string;
    logoUrl?: string;
    overrides?: EmailOverrides;
}

/**
 * Send booking confirmation email to the customer
 */
export async function sendCustomerConfirmation(data: BookingEmailData) {
    try {
        const dateFormatted = new Date(data.date + 'T12:00:00').toLocaleDateString('en-US', {
            weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
        });

        const priceStr = data.priceCents > 0 ? `$${(data.priceCents / 100).toFixed(2)} ${data.currency}` : 'Free';
        const refId = data.bookingId.slice(0, 8).toUpperCase();

        // Determine header content and payment section based on payment method
        let headerIcon = '✅';
        let headerBg = '#dcfce7';
        let headerTitle = 'Booking Confirmed';
        let headerSubtitle = data.confirmationMessage || 'We look forward to seeing you!';
        let paymentSection = '';

        if (data.paymentMethod === 'etransfer') {
            headerIcon = '📅';
            headerBg = '#eff6ff';
            headerTitle = 'Appointment Request Received';
            headerSubtitle = 'Your appointment time is being held. Complete the step below to confirm it.';
            if (data.etransferEmail) {
                paymentSection = `
                <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 16px; margin-top: 16px;">
                    <p style="margin: 0 0 8px; color: #92400e; font-size: 14px; font-weight: 700;">One step left to confirm your appointment</p>
                    <p style="margin: 0; color: #78350f; font-size: 14px; line-height: 1.6;">
                        Please send an Interac e-Transfer of <strong>${priceStr}</strong> to
                        <strong>${data.etransferEmail}</strong> and include
                        <strong>${refId}</strong> in the message field so we can match it to your booking.
                    </p>
                    <p style="margin: 10px 0 0; color: #92400e; font-size: 13px; line-height: 1.5;">
                        Once received, we'll send you a confirmation email.
                    </p>
                </div>
                `;
            }
        } else if (data.paymentMethod === 'none') {
            paymentSection = `
            <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 14px; margin-top: 16px;">
                <p style="margin: 0; color: #166534; font-size: 14px;">
                    💵 <strong>Payment due at appointment</strong> — please bring ${priceStr} to your appointment.
                </p>
            </div>
            `;
        }

        const subject = data.paymentMethod === 'etransfer'
            ? `Appointment Request: ${data.serviceName} on ${new Date(data.date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
            : `Booking Confirmed — ${data.serviceName}`;

        const plainText = data.paymentMethod === 'etransfer'
            ? `Appointment Request Received\n\nYour appointment time for ${data.serviceName} on ${dateFormatted} at ${data.startTime} is being held.\n\nTo confirm it, please send an Interac e-Transfer of ${priceStr} to ${data.etransferEmail ?? 'your service provider'} with reference ${refId} in the message field.\n\nOnce received, we'll send a confirmation email.${data.cancelUrl ? `\n\nNeed to cancel? ${data.cancelUrl}` : ''}`
            : `Booking Confirmed\n\n${data.serviceName}\n${dateFormatted} at ${data.startTime}\n${data.duration} min — ${priceStr}${data.cancelUrl ? `\n\nNeed to cancel? ${data.cancelUrl}` : ''}`;

        const bookingSubject = data.overrides?.subject || subject;
        const bookingHeading = data.overrides?.heading || headerTitle;
        const bookingSubheading = data.overrides?.subheading || headerSubtitle;

        await resend.emails.send({
            from: `${data.siteName || 'Keystone Web Design'} <bookings@keystoneweb.ca>`,
            to: data.customerEmail,
            subject: bookingSubject,
            text: plainText,
            html: `
                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 500px; margin: 0 auto;">
                    ${buildEmailLogoHeader({ logoUrl: data.logoUrl, fallbackEmoji: headerIcon, fallbackBg: headerBg, heading: bookingHeading, subheading: bookingSubheading })}

                    <div style="background: #f9fafb; border-radius: 8px; padding: 16px;">
                        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
                            <tr><td style="padding: 6px 0; color: #6b7280;">Service</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${data.serviceName}</td></tr>
                            ${data.selectedOptionName ? `<tr><td style="padding: 6px 0; color: #6b7280;">Option</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${data.selectedOptionName}</td></tr>` : ''}
                            <tr><td style="padding: 6px 0; color: #6b7280;">Date</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${dateFormatted}</td></tr>
                            <tr><td style="padding: 6px 0; color: #6b7280;">Time</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${data.startTime}</td></tr>
                            <tr><td style="padding: 6px 0; color: #6b7280;">Duration</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${data.duration} min</td></tr>
                            <tr><td style="padding: 6px 0; color: #6b7280;">Price</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${priceStr}</td></tr>
                            <tr><td style="padding: 6px 0; color: #6b7280;">Ref #</td><td style="padding: 6px 0; text-align: right; font-weight: 600; font-family: monospace; color: #111827;">${refId}</td></tr>
                        </table>
                    </div>

                    ${paymentSection}

                    ${data.cancelUrl ? `
                    <p style="margin-top: 20px; font-size: 12px; color: #9ca3af; text-align: center;">
                        Need to cancel? <a href="${data.cancelUrl}" style="color: #6b7280; text-decoration: underline;">Cancel this booking</a>
                    </p>` : ''}

                    ${buildEmailFooter(data.siteName, data.overrides?.footerText)}
                </div>
            `,
        });

        return { success: true };
    } catch (error) {
        console.error('Failed to send customer confirmation email:', error);
        return { success: false, error };
    }
}

/**
 * Send new booking notification email to the business owner
 */
export async function sendOwnerNotification(data: BookingEmailData, ownerEmail: string) {
    try {
        const dateFormatted = new Date(data.date + 'T12:00:00').toLocaleDateString('en-US', {
            weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
        });

        const priceStr = data.priceCents > 0 ? `$${(data.priceCents / 100).toFixed(2)} ${data.currency}` : 'Free';
        const refId = data.bookingId.slice(0, 8).toUpperCase();

        const paymentMethodLabel = data.paymentMethod === 'etransfer' ? 'Interac e-Transfer'
            : data.paymentMethod === 'stripe' ? 'Stripe (paid online)'
            : 'Pay in person';

        // Payment-specific action section for the owner
        let actionSection = '';
        if (data.paymentMethod === 'etransfer') {
            const dashboardBtn = data.dashboardUrl
                ? `<div style="margin-top: 12px; text-align: center;">
                    <a href="${data.dashboardUrl}" style="display: inline-block; background: #92400e; color: #fff; font-size: 13px; font-weight: 700; text-decoration: none; padding: 9px 20px; border-radius: 6px;">
                        Go to Booking Dashboard →
                    </a>
                   </div>`
                : '';
            actionSection = `
            <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 16px; margin-top: 16px;">
                <h3 style="margin: 0 0 8px; color: #92400e; font-size: 14px; font-weight: 700;">⚠️ Awaiting e-Transfer Payment</h3>
                <p style="margin: 0 0 8px; color: #78350f; font-size: 14px; line-height: 1.5;">
                    <strong>${data.customerName}</strong> has submitted a booking but payment has not yet been received.
                    They have been instructed to send <strong>${priceStr}</strong> (Ref: <strong>${refId}</strong>) to your e-transfer address.
                </p>
                <p style="margin: 0; color: #92400e; font-size: 13px; line-height: 1.5;">
                    Once you receive the e-transfer, log in to your dashboard and confirm the booking.
                    This will send <strong>${data.customerName}</strong> their booking confirmation email.
                </p>
                ${dashboardBtn}
            </div>
            `;
        } else if (data.paymentMethod === 'none') {
            actionSection = `
            <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 14px; margin-top: 16px;">
                <p style="margin: 0; color: #166534; font-size: 14px;">
                    💵 <strong>Collect payment in person</strong> — remember to collect <strong>${priceStr}</strong> at the time of the appointment.
                </p>
            </div>
            `;
        }

        const subject = data.paymentMethod === 'etransfer'
            ? `New Booking (Awaiting Payment) — ${data.serviceName} with ${data.customerName}`
            : `New Booking — ${data.serviceName} with ${data.customerName}`;

        await resend.emails.send({
            from: 'Keystone Web Design <bookings@keystoneweb.ca>',
            to: ownerEmail,
            subject,
            html: `
                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 500px; margin: 0 auto;">
                    <div style="text-align: center; padding: 24px 0;">
                        <div style="width: 48px; height: 48px; background: #dbeafe; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-size: 24px;">📅</div>
                        <h1 style="margin: 12px 0 4px; font-size: 22px; color: #111827;">New Booking</h1>
                        <p style="margin: 0; color: #6b7280; font-size: 14px;">You have a new appointment request</p>
                    </div>

                    <div style="background: #f9fafb; border-radius: 8px; padding: 16px; margin-bottom: 16px;">
                        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
                            <tr><td style="padding: 6px 0; color: #6b7280;">Service</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${data.serviceName}</td></tr>
                            ${data.selectedOptionName ? `<tr><td style="padding: 6px 0; color: #6b7280;">Option</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${data.selectedOptionName}</td></tr>` : ''}
                            <tr><td style="padding: 6px 0; color: #6b7280;">Date</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${dateFormatted}</td></tr>
                            <tr><td style="padding: 6px 0; color: #6b7280;">Time</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${data.startTime}</td></tr>
                            <tr><td style="padding: 6px 0; color: #6b7280;">Duration</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${data.duration} min</td></tr>
                            <tr><td style="padding: 6px 0; color: #6b7280;">Price</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${priceStr}</td></tr>
                            <tr><td style="padding: 6px 0; color: #6b7280;">Payment</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${paymentMethodLabel}</td></tr>
                            <tr><td style="padding: 6px 0; color: #6b7280;">Ref #</td><td style="padding: 6px 0; text-align: right; font-weight: 600; font-family: monospace; color: #111827;">${refId}</td></tr>
                        </table>
                    </div>

                    <div style="background: #f0f9ff; border-radius: 8px; padding: 16px;">
                        <h3 style="margin: 0 0 8px; font-size: 14px; color: #0c4a6e;">Customer Details</h3>
                        <p style="margin: 2px 0; font-size: 14px; color: #111827;"><strong>${data.customerName}</strong></p>
                        <p style="margin: 2px 0; font-size: 14px; color: #111827;">📧 ${data.customerEmail}</p>
                        ${data.customerPhone ? `<p style="margin: 2px 0; font-size: 14px; color: #111827;">📱 ${data.customerPhone}</p>` : ''}
                        ${data.notes ? `<p style="margin: 8px 0 0; font-size: 13px; color: #6b7280;"><em>Notes: ${data.notes}</em></p>` : ''}
                    </div>

                    ${actionSection}

                    <p style="margin-top: 24px; font-size: 12px; color: #9ca3af; text-align: center;">
                        Powered by Keystone Web Design
                    </p>
                </div>
            `,
        });

        return { success: true };
    } catch (error) {
        console.error('Failed to send owner notification email:', error);
        return { success: false, error };
    }
}

/**
 * Send payment confirmed / booking confirmed email to the customer
 * Called when the owner marks an e-transfer booking as confirmed
 */
export async function sendCustomerPaymentConfirmed(data: BookingEmailData) {
    try {
        const dateFormatted = new Date(data.date + 'T12:00:00').toLocaleDateString('en-US', {
            weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
        });

        const priceStr = data.priceCents > 0 ? `$${(data.priceCents / 100).toFixed(2)} ${data.currency}` : 'Free';
        const refId = data.bookingId.slice(0, 8).toUpperCase();

        const bpcHeading = data.overrides?.heading || 'Payment Received — Booking Confirmed';
        const bpcSubject = data.overrides?.subject || `Booking Confirmed — ${data.serviceName}`;

        await resend.emails.send({
            from: `${data.siteName || 'Keystone Web Design'} <bookings@keystoneweb.ca>`,
            to: data.customerEmail,
            subject: bpcSubject,
            html: `
                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 500px; margin: 0 auto;">
                    ${buildEmailLogoHeader({ logoUrl: data.logoUrl, fallbackEmoji: '✅', fallbackBg: '#dcfce7', heading: bpcHeading, subheading: data.overrides?.subheading })}

                    <div style="background: #f9fafb; border-radius: 8px; padding: 16px;">
                        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
                            <tr><td style="padding: 6px 0; color: #6b7280;">Service</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${data.serviceName}</td></tr>
                            ${data.selectedOptionName ? `<tr><td style="padding: 6px 0; color: #6b7280;">Option</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${data.selectedOptionName}</td></tr>` : ''}
                            <tr><td style="padding: 6px 0; color: #6b7280;">Date</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${dateFormatted}</td></tr>
                            <tr><td style="padding: 6px 0; color: #6b7280;">Time</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${data.startTime}</td></tr>
                            <tr><td style="padding: 6px 0; color: #6b7280;">Duration</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${data.duration} min</td></tr>
                            <tr><td style="padding: 6px 0; color: #6b7280;">Amount Paid</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${priceStr}</td></tr>
                            <tr><td style="padding: 6px 0; color: #6b7280;">Ref #</td><td style="padding: 6px 0; text-align: right; font-weight: 600; font-family: monospace; color: #111827;">${refId}</td></tr>
                        </table>
                    </div>

                    <div style="background: #dcfce7; border-radius: 8px; padding: 14px; margin-top: 16px;">
                        <p style="margin: 0; color: #166534; font-size: 14px; text-align: center;">
                            ✓ Your e-transfer payment has been confirmed
                        </p>
                    </div>

                    ${buildEmailFooter(data.siteName, data.overrides?.footerText)}
                </div>
            `,
        });

        return { success: true };
    } catch (error) {
        console.error('Failed to send customer payment confirmed email:', error);
        return { success: false, error };
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Order Emails
// ═══════════════════════════════════════════════════════════════════════════════

interface OrderEmailData {
    orderId: string;
    items: Array<{ name: string; price_cents: number; qty: number; variants?: Record<string, string> }>;
    subtotalCents: number;
    shippingCents?: number;
    shippingMethod?: string;
    taxCents?: number;
    taxLabel?: string;
    currency: string;
    customerName: string;
    customerEmail: string;
    customerPhone?: string;
    shippingAddress?: { line1?: string; city?: string; region?: string; province?: string; postal?: string; country?: string };
    paymentMethod: string;
    etransferEmail?: string;
    siteName?: string;
    siteOrigin?: string | null;
    logoUrl?: string;
    overrides?: EmailOverrides;
    notes?: string;
    trackingNumber?: string;
    trackingCarrier?: string;
}

export async function sendOrderConfirmation(data: OrderEmailData) {
    try {
        const refId = `ORDER-${data.orderId.slice(0, 8).toUpperCase()}`;
        const orderTotalCents = data.subtotalCents + (data.shippingCents || 0) + (data.taxCents || 0);
        const total = `$${(orderTotalCents / 100).toFixed(2)} ${data.currency}`;
        const subtotalStr = `$${(data.subtotalCents / 100).toFixed(2)}`;
        const shippingStr = data.shippingCents ? `$${(data.shippingCents / 100).toFixed(2)}` : 'Free';
        const taxStr = data.taxCents ? `$${(data.taxCents / 100).toFixed(2)}` : '';

        const itemsHtml = data.items.map(item => {
            const varStr = item.variants ? Object.values(item.variants).join(', ') : '';
            return `<tr>
                <td style="padding:6px 0;color:#111827;font-size:14px;">${item.name}${varStr ? ` <span style="color:#6b7280">(${varStr})</span>` : ''}</td>
                <td style="padding:6px 0;text-align:center;color:#6b7280;font-size:14px;">x${item.qty}</td>
                <td style="padding:6px 0;text-align:right;font-weight:600;color:#111827;font-size:14px;">$${(item.price_cents * item.qty / 100).toFixed(2)}</td>
            </tr>`;
        }).join('');

        const isEtransfer = data.paymentMethod === 'etransfer' && data.etransferEmail;

        let paymentSection = '';
        if (isEtransfer) {
            paymentSection = `
                <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:16px;margin-top:16px;">
                    <h3 style="margin:0 0 8px;color:#92400e;font-size:14px;">💸 Payment via Interac e-Transfer</h3>
                    <p style="margin:0;color:#78350f;font-size:14px;">Send <strong>${total}</strong> to:</p>
                    <p style="margin:4px 0;color:#78350f;font-size:15px;font-weight:700;font-family:monospace;">${data.etransferEmail}</p>
                    <p style="margin:4px 0 0;color:#92400e;font-size:12px;">Include this reference in the message field: <strong>${refId}</strong></p>
                    <p style="margin:8px 0 0;color:#92400e;font-size:12px;">Your order will be confirmed once payment is received.</p>
                </div>`;
        }

        const emailSubject = isEtransfer
            ? `Order Received — ${refId}`
            : `Order Confirmed — ${refId}`;
        const emailHeading = isEtransfer
            ? 'Order Received'
            : 'Order Confirmed';
        const emailSubheading = isEtransfer
            ? `Thank you for your order, ${data.customerName}! Please complete your payment below.`
            : `Thank you for your order, ${data.customerName}!`;
        const headingBg = isEtransfer ? '#fef3c7' : '#dcfce7';
        const headingEmoji = isEtransfer ? '🛍️' : '🛍️';
        const finalSubject = data.overrides?.subject || emailSubject;
        const finalHeading = data.overrides?.heading || emailHeading;
        const finalSubheading = data.overrides?.subheading || emailSubheading;
        const trackingPageUrl = buildOrderTrackingUrl(data.siteOrigin, data.orderId);
        const trackingButton = trackingPageUrl ? `
            <div style="text-align:center;margin-top:20px;">
                <a href="${trackingPageUrl}" style="display:inline-block;background:#111827;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:11px 22px;border-radius:8px;">View order updates</a>
                <p style="margin:8px 0 0;font-size:11px;color:#9ca3af;">Bookmark this page to track shipping &amp; status changes anytime.</p>
            </div>` : '';

        await resend.emails.send({
            from: `${data.siteName || 'Keystone Web Design'} <orders@keystoneweb.ca>`,
            to: data.customerEmail,
            subject: finalSubject,
            html: `
                <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:500px;margin:0 auto;">
                    ${buildEmailLogoHeader({ logoUrl: data.logoUrl, fallbackEmoji: headingEmoji, fallbackBg: headingBg, heading: finalHeading, subheading: finalSubheading })}
                    <div style="background:#f9fafb;border-radius:8px;padding:16px;">
                        <table style="width:100%;border-collapse:collapse;">${itemsHtml}
                            <tr><td colspan="2" style="padding:8px 0 4px;border-top:1px solid #e5e7eb;color:#6b7280;font-size:14px;">Subtotal</td><td style="padding:8px 0 4px;border-top:1px solid #e5e7eb;text-align:right;font-weight:600;color:#111827;font-size:14px;">${subtotalStr}</td></tr>
                            ${data.shippingCents !== undefined ? `<tr><td colspan="2" style="padding:4px 0;color:#6b7280;font-size:14px;">Shipping${data.shippingMethod ? ` (${data.shippingMethod})` : ''}</td><td style="padding:4px 0;text-align:right;color:#111827;font-size:14px;">${shippingStr}</td></tr>` : ''}
                            ${data.taxCents ? `<tr><td colspan="2" style="padding:4px 0;color:#6b7280;font-size:14px;">${data.taxLabel || 'Tax'}</td><td style="padding:4px 0;text-align:right;color:#111827;font-size:14px;">${taxStr}</td></tr>` : ''}
                            <tr><td colspan="2" style="padding:8px 0 4px;border-top:1px solid #e5e7eb;color:#111827;font-size:14px;font-weight:700;">Total</td><td style="padding:8px 0 4px;border-top:1px solid #e5e7eb;text-align:right;font-weight:700;color:#111827;font-size:16px;">${total}</td></tr>
                        </table>
                    </div>
                    ${paymentSection}
                    ${trackingButton}
                    <p style="margin-top:16px;font-size:12px;color:#9ca3af;text-align:center;">Ref: ${refId}</p>
                    ${buildEmailFooter(data.siteName, data.overrides?.footerText)}
                </div>`,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send order confirmation email:', error);
        return { success: false, error };
    }
}

export async function sendOrderNotification(data: OrderEmailData, ownerEmail: string) {
    try {
        const refId = `ORDER-${data.orderId.slice(0, 8).toUpperCase()}`;
        const orderTotalCents = data.subtotalCents + (data.shippingCents || 0) + (data.taxCents || 0);
        const total = `$${(orderTotalCents / 100).toFixed(2)} ${data.currency}`;
        const itemsSummary = data.items.map(i => `${i.qty}x ${i.name}`).join(', ');

        const isEtransfer = data.paymentMethod === 'etransfer';
        const ownerSubject = isEtransfer
            ? `New Order (Awaiting Payment) — ${refId} from ${data.customerName}`
            : `New Order — ${refId} from ${data.customerName}`;
        const ownerHeading = isEtransfer ? 'New Order (Awaiting Payment)' : 'New Order';
        const paymentLabel = isEtransfer ? 'Interac e-Transfer' : data.paymentMethod === 'stripe' ? 'Stripe' : data.paymentMethod;

        let awaitingPaymentSection = '';
        if (isEtransfer) {
            awaitingPaymentSection = `
                <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:16px;margin-top:16px;">
                    <h3 style="margin:0 0 8px;color:#92400e;font-size:14px;">⏳ Awaiting e-Transfer Payment</h3>
                    <p style="margin:0;color:#78350f;font-size:14px;">The customer has been asked to send <strong>${total}</strong> via Interac e-Transfer with reference <strong>${refId}</strong>.</p>
                    <p style="margin:8px 0 0;color:#92400e;font-size:13px;">Once you receive the e-transfer, go to your orders dashboard and click <strong>"Mark Paid &amp; Confirm"</strong> to confirm the order. This will send the customer their order confirmation email.</p>
                </div>`;
        }

        await resend.emails.send({
            from: 'Keystone Web Design <orders@keystoneweb.ca>',
            to: ownerEmail,
            subject: ownerSubject,
            html: `
                <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:500px;margin:0 auto;">
                    <div style="text-align:center;padding:24px 0;">
                        <div style="width:48px;height:48px;background:#dbeafe;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:24px;">📦</div>
                        <h1 style="margin:12px 0 4px;font-size:22px;color:#111827;">${ownerHeading}</h1>
                        <p style="margin:0;color:#6b7280;font-size:14px;">${refId} — ${total}</p>
                    </div>
                    <div style="background:#f9fafb;border-radius:8px;padding:16px;margin-bottom:16px;">
                        <p style="margin:0;font-size:14px;color:#111827;"><strong>Items:</strong> ${itemsSummary}</p>
                        ${data.shippingCents ? `<p style="margin:4px 0 0;font-size:14px;color:#111827;"><strong>Shipping:</strong> $${(data.shippingCents / 100).toFixed(2)}${data.shippingMethod ? ` (${data.shippingMethod})` : ''}</p>` : ''}
                        ${data.taxCents ? `<p style="margin:4px 0 0;font-size:14px;color:#111827;"><strong>${data.taxLabel || 'Tax'}:</strong> $${(data.taxCents / 100).toFixed(2)}</p>` : ''}
                        <p style="margin:8px 0 0;font-size:14px;color:#111827;"><strong>Payment:</strong> ${paymentLabel}</p>
                    </div>
                    <div style="background:#f0f9ff;border-radius:8px;padding:16px;">
                        <h3 style="margin:0 0 8px;font-size:14px;color:#0c4a6e;">Customer</h3>
                        <p style="margin:2px 0;font-size:14px;color:#111827;"><strong>${data.customerName}</strong></p>
                        <p style="margin:2px 0;font-size:14px;color:#111827;">📧 ${data.customerEmail}</p>
                        ${data.customerPhone ? `<p style="margin:2px 0;font-size:14px;color:#111827;">📱 ${data.customerPhone}</p>` : ''}
                        ${data.shippingAddress ? `<p style="margin:8px 0 0;font-size:13px;color:#6b7280;">📍 ${[data.shippingAddress.line1, data.shippingAddress.city, data.shippingAddress.region || data.shippingAddress.province, data.shippingAddress.postal, data.shippingAddress.country].filter(Boolean).join(', ')}</p>` : ''}
                    </div>
                    ${data.notes ? `
                    <div style="background:#fefce8;border:1px solid #fef08a;border-radius:8px;padding:14px;margin-top:16px;">
                        <h3 style="margin:0 0 6px;font-size:13px;color:#713f12;">📝 Customer notes</h3>
                        <p style="margin:0;font-size:14px;color:#422006;white-space:pre-wrap;">${escapeEmailHtml(data.notes)}</p>
                    </div>` : ''}
                    ${awaitingPaymentSection}
                    <p style="margin-top:24px;font-size:12px;color:#9ca3af;text-align:center;">Powered by Keystone Web Design</p>
                </div>`,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send order notification email:', error);
        return { success: false, error };
    }
}

/**
 * Send payment confirmed / order confirmed email to the customer
 * Called when the owner marks an e-transfer order as paid
 */
export async function sendOrderPaymentConfirmed(data: OrderEmailData) {
    try {
        const refId = `ORDER-${data.orderId.slice(0, 8).toUpperCase()}`;
        const orderTotalCents = data.subtotalCents + (data.shippingCents || 0) + (data.taxCents || 0);
        const total = `$${(orderTotalCents / 100).toFixed(2)} ${data.currency}`;

        const itemsHtml = data.items.map(item => {
            const varStr = item.variants ? Object.values(item.variants).join(', ') : '';
            return `<tr>
                <td style="padding:6px 0;color:#111827;font-size:14px;">${item.name}${varStr ? ` <span style="color:#6b7280">(${varStr})</span>` : ''}</td>
                <td style="padding:6px 0;text-align:center;color:#6b7280;font-size:14px;">x${item.qty}</td>
                <td style="padding:6px 0;text-align:right;font-weight:600;color:#111827;font-size:14px;">$${(item.price_cents * item.qty / 100).toFixed(2)}</td>
            </tr>`;
        }).join('');

        const opcHeading = data.overrides?.heading || 'Payment Received — Order Confirmed';
        const opcSubject = data.overrides?.subject || `Payment Received — Order Confirmed — ${refId}`;

        await resend.emails.send({
            from: `${data.siteName || 'Keystone Web Design'} <orders@keystoneweb.ca>`,
            to: data.customerEmail,
            subject: opcSubject,
            html: `
                <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:500px;margin:0 auto;">
                    ${buildEmailLogoHeader({ logoUrl: data.logoUrl, fallbackEmoji: '✅', fallbackBg: '#dcfce7', heading: opcHeading, subheading: data.overrides?.subheading || refId })}
                    <div style="background:#f9fafb;border-radius:8px;padding:16px;">
                        <table style="width:100%;border-collapse:collapse;">${itemsHtml}
                            ${data.shippingCents ? `<tr><td colspan="2" style="padding:4px 0;border-top:1px solid #e5e7eb;color:#6b7280;font-size:14px;">Shipping${data.shippingMethod ? ` (${data.shippingMethod})` : ''}</td><td style="padding:4px 0;border-top:1px solid #e5e7eb;text-align:right;color:#111827;font-size:14px;">$${(data.shippingCents / 100).toFixed(2)}</td></tr>` : ''}
                            ${data.taxCents ? `<tr><td colspan="2" style="padding:4px 0;color:#6b7280;font-size:14px;">${data.taxLabel || 'Tax'}</td><td style="padding:4px 0;text-align:right;color:#111827;font-size:14px;">$${(data.taxCents / 100).toFixed(2)}</td></tr>` : ''}
                            <tr><td colspan="2" style="padding:8px 0 4px;border-top:1px solid #e5e7eb;color:#111827;font-size:14px;font-weight:700;">Amount Paid</td><td style="padding:8px 0 4px;border-top:1px solid #e5e7eb;text-align:right;font-weight:700;color:#111827;font-size:16px;">${total}</td></tr>
                        </table>
                    </div>
                    <div style="background:#dcfce7;border-radius:8px;padding:14px;margin-top:16px;">
                        <p style="margin:0;color:#166534;font-size:14px;text-align:center;">
                            ✓ Your e-transfer payment has been confirmed and your order is now being processed.
                        </p>
                    </div>
                    <p style="margin-top:16px;font-size:12px;color:#9ca3af;text-align:center;">Ref: ${refId}</p>
                    ${buildEmailFooter(data.siteName, data.overrides?.footerText)}
                </div>`,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send order payment confirmed email:', error);
        return { success: false, error };
    }
}

/**
 * Build a tracking URL for common carriers from a bare tracking number.
 * Falls back to a Google search so any carrier name still produces a clickable link.
 */
function buildTrackingUrl(trackingNumber: string, carrier?: string): string | null {
    if (!trackingNumber) return null;
    const c = (carrier || '').trim().toLowerCase();
    if (!c) return `https://www.google.com/search?q=${encodeURIComponent('track ' + trackingNumber)}`;
    if (c.includes('canada post')) return `https://www.canadapost-postescanada.ca/track-reperage/en#/search?searchFor=${encodeURIComponent(trackingNumber)}`;
    if (c.includes('ups')) return `https://www.ups.com/track?tracknum=${encodeURIComponent(trackingNumber)}`;
    if (c.includes('fedex')) return `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(trackingNumber)}`;
    if (c.includes('usps')) return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(trackingNumber)}`;
    if (c.includes('purolator')) return `https://www.purolator.com/en/shipping/tracker?pin=${encodeURIComponent(trackingNumber)}`;
    if (c.includes('dhl')) return `https://www.dhl.com/ca-en/home/tracking.html?tracking-id=${encodeURIComponent(trackingNumber)}`;
    return `https://www.google.com/search?q=${encodeURIComponent((carrier || '') + ' ' + trackingNumber)}`;
}

/**
 * Sent to the customer when the owner marks an order as shipped.
 * Includes tracking number/carrier + a deep-link to the carrier's tracker.
 */
export async function sendOrderShipped(data: OrderEmailData) {
    try {
        const refId = `ORDER-${data.orderId.slice(0, 8).toUpperCase()}`;
        const trackingUrl = data.trackingNumber ? buildTrackingUrl(data.trackingNumber, data.trackingCarrier) : null;

        const trackingBlock = data.trackingNumber ? `
            <div style="background:#ede9fe;border:1px solid #c4b5fd;border-radius:8px;padding:16px;margin-top:16px;">
                <h3 style="margin:0 0 8px;color:#5b21b6;font-size:14px;">📬 Tracking</h3>
                ${data.trackingCarrier ? `<p style="margin:2px 0;color:#4c1d95;font-size:14px;"><strong>Carrier:</strong> ${data.trackingCarrier}</p>` : ''}
                <p style="margin:2px 0;color:#4c1d95;font-size:14px;"><strong>Tracking #:</strong> <span style="font-family:monospace;">${data.trackingNumber}</span></p>
                ${trackingUrl ? `<p style="margin:10px 0 0;"><a href="${trackingUrl}" style="background:#7c3aed;color:#ffffff;text-decoration:none;padding:8px 14px;border-radius:6px;font-size:13px;font-weight:600;display:inline-block;">Track your package →</a></p>` : ''}
            </div>
        ` : '';

        const shippedHeading = data.overrides?.heading || 'Your order has shipped';
        const shippedSubheading = data.overrides?.subheading || `Thanks ${data.customerName} — it's on its way!`;
        const shippedSubject = data.overrides?.subject || `Your order has shipped — ${refId}`;

        await resend.emails.send({
            from: `${data.siteName || 'Keystone Web Design'} <orders@keystoneweb.ca>`,
            to: data.customerEmail,
            subject: shippedSubject,
            html: `
                <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:500px;margin:0 auto;">
                    ${buildEmailLogoHeader({ logoUrl: data.logoUrl, fallbackEmoji: '🚚', fallbackBg: '#ede9fe', heading: shippedHeading, subheading: shippedSubheading })}
                    ${trackingBlock}
                    ${data.shippingAddress ? `
                    <div style="background:#f9fafb;border-radius:8px;padding:14px;margin-top:16px;">
                        <h3 style="margin:0 0 6px;color:#111827;font-size:13px;">Shipping to</h3>
                        <p style="margin:0;font-size:14px;color:#111827;">${[data.shippingAddress.line1, data.shippingAddress.city, data.shippingAddress.region || data.shippingAddress.province, data.shippingAddress.postal, data.shippingAddress.country].filter(Boolean).join(', ')}</p>
                    </div>` : ''}
                    <p style="margin-top:16px;font-size:12px;color:#9ca3af;text-align:center;">Ref: ${refId}</p>
                    ${buildEmailFooter(data.siteName, data.overrides?.footerText)}
                </div>`,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send order shipped email:', error);
        return { success: false, error };
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Vendor / Mixed-Cart Order Emails
// ═══════════════════════════════════════════════════════════════════════════════

interface MixedOrderItem {
    name: string;
    price_cents: number;
    qty: number;
    variants?: Record<string, string>;
    fulfillment: 'self' | 'vendor';
    vendorName?: string;
    paymentConfirmed?: boolean;
}

/**
 * Send a mixed-order confirmation to the customer.
 * Shows per-item payment status: "Payment confirmed" vs "Look out for email from [Vendor]"
 */
export async function sendMixedOrderConfirmation(data: {
    orderId: string;
    items: MixedOrderItem[];
    subtotalCents: number;
    shippingCents?: number;
    shippingMethod?: string;
    currency: string;
    customerName: string;
    customerEmail: string;
    paymentMethod: string;
    etransferEmail?: string;
    siteName?: string;
    siteOrigin?: string | null;
    logoUrl?: string;
    overrides?: EmailOverrides;
}) {
    try {
        const refId = `ORDER-${data.orderId.slice(0, 8).toUpperCase()}`;
        const orderTotalCents = data.subtotalCents + (data.shippingCents || 0);
        const total = `$${(orderTotalCents / 100).toFixed(2)} ${data.currency}`;

        const itemsHtml = data.items.map(item => {
            const varStr = item.variants ? Object.values(item.variants).join(', ') : '';
            const statusBadge = item.fulfillment === 'vendor' && !item.paymentConfirmed
                ? `<span style="display:inline-block;background:#fef3c7;color:#92400e;font-size:11px;padding:2px 8px;border-radius:4px;margin-left:8px;">Pending — look out for email from ${item.vendorName}</span>`
                : `<span style="display:inline-block;background:#dcfce7;color:#166534;font-size:11px;padding:2px 8px;border-radius:4px;margin-left:8px;">Payment confirmed</span>`;

            return `<tr>
                <td style="padding:8px 0;color:#111827;font-size:14px;">
                    ${item.name}${varStr ? ` <span style="color:#6b7280">(${varStr})</span>` : ''}
                    <br/>${statusBadge}
                </td>
                <td style="padding:8px 0;text-align:center;color:#6b7280;font-size:14px;">x${item.qty}</td>
                <td style="padding:8px 0;text-align:right;font-weight:600;color:#111827;font-size:14px;">$${(item.price_cents * item.qty / 100).toFixed(2)}</td>
            </tr>`;
        }).join('');

        const hasExternalItems = data.items.some(i => i.fulfillment === 'vendor' && !i.paymentConfirmed);
        const externalVendors = [...new Set(data.items.filter(i => i.fulfillment === 'vendor' && !i.paymentConfirmed).map(i => i.vendorName))];

        let externalNote = '';
        if (hasExternalItems) {
            externalNote = `
                <div style="background:#fef3c7;border:1px solid #fde68a;border-radius:8px;padding:16px;margin-top:16px;">
                    <h3 style="margin:0 0 8px;color:#92400e;font-size:14px;">Next Steps</h3>
                    <p style="margin:0;color:#78350f;font-size:14px;">Some items in your order require separate payment processing. You'll receive an email from <strong>${externalVendors.join(', ')}</strong> with payment instructions for those items.</p>
                </div>`;
        }

        const mixedHeading = data.overrides?.heading || 'Order Received';
        const mixedSubheading = data.overrides?.subheading || `Thank you for your order, ${data.customerName}!`;
        const mixedSubject = data.overrides?.subject || `Order Received — ${refId}`;
        const mixedTrackingUrl = buildOrderTrackingUrl(data.siteOrigin, data.orderId);
        const mixedTrackingButton = mixedTrackingUrl ? `
            <div style="text-align:center;margin-top:20px;">
                <a href="${mixedTrackingUrl}" style="display:inline-block;background:#111827;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:11px 22px;border-radius:8px;">View order updates</a>
                <p style="margin:8px 0 0;font-size:11px;color:#9ca3af;">Bookmark this page to track shipping &amp; status changes anytime.</p>
            </div>` : '';

        await resend.emails.send({
            from: `${data.siteName || 'Keystone Web Design'} <orders@keystoneweb.ca>`,
            to: data.customerEmail,
            subject: mixedSubject,
            html: `
                <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:500px;margin:0 auto;">
                    ${buildEmailLogoHeader({ logoUrl: data.logoUrl, fallbackEmoji: '🛍️', fallbackBg: '#dbeafe', heading: mixedHeading, subheading: mixedSubheading })}
                    <div style="background:#f9fafb;border-radius:8px;padding:16px;">
                        <table style="width:100%;border-collapse:collapse;">${itemsHtml}
                            <tr><td colspan="3" style="padding:8px 0 4px;border-top:1px solid #e5e7eb;text-align:right;font-weight:700;color:#111827;font-size:16px;">${total}</td></tr>
                        </table>
                    </div>
                    ${externalNote}
                    ${mixedTrackingButton}
                    <p style="margin-top:16px;font-size:12px;color:#9ca3af;text-align:center;">Ref: ${refId}</p>
                    ${buildEmailFooter(data.siteName, data.overrides?.footerText)}
                </div>`,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send mixed order confirmation:', error);
        return { success: false, error };
    }
}

/**
 * Notify a vendor about a new order that needs their attention.
 * Includes customer info + a link to the vendor portal.
 */
export async function sendVendorOrderNotification(data: {
    orderId: string;
    vendorName: string;
    vendorEmail: string;
    customerName: string;
    customerEmail: string;
    customerPhone?: string;
    shippingAddress?: {
        line1?: string;
        city?: string;
        region?: string;
        province?: string;
        postal?: string;
        country?: string;
    } | null;
    items: Array<{ name: string; price_cents: number; qty: number }>;
    subtotalCents: number;
    currency: string;
    portalToken?: string;
    siteName?: string;
}) {
    try {
        const refId = `ORDER-${data.orderId.slice(0, 8).toUpperCase()}`;
        const total = `$${(data.subtotalCents / 100).toFixed(2)} ${data.currency}`;
        const itemsSummary = data.items.map(i => `${i.qty}x ${i.name}`).join(', ');

        const portalUrl = data.portalToken
            ? `${process.env.NEXT_PUBLIC_APP_URL || 'https://keystoneweb.ca'}/vendor-portal?token=${data.portalToken}`
            : null;

        const portalButton = portalUrl
            ? `<div style="text-align:center;margin-top:20px;">
                    <a href="${portalUrl}" style="display:inline-block;background:#2563eb;color:white;font-weight:700;font-size:14px;padding:12px 24px;border-radius:8px;text-decoration:none;">View & Manage Orders</a>
                    <p style="margin:8px 0 0;font-size:12px;color:#6b7280;">Use this link to mark orders as paid, shipped, or completed</p>
               </div>`
            : '';

        const addressHtml = data.shippingAddress
            ? `<p style="margin:8px 0 0;font-size:13px;color:#6b7280;">📍 ${[data.shippingAddress.line1, data.shippingAddress.city, data.shippingAddress.region || data.shippingAddress.province, data.shippingAddress.postal, data.shippingAddress.country].filter(Boolean).join(', ')}</p>`
            : '';

        await resend.emails.send({
            from: `${data.siteName || 'Keystone Web Design'} <orders@keystoneweb.ca>`,
            to: data.vendorEmail,
            subject: `New Order from ${data.siteName || 'Store'} — ${refId}`,
            html: `
                <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:500px;margin:0 auto;">
                    <div style="text-align:center;padding:24px 0;">
                        <div style="width:48px;height:48px;background:#dbeafe;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:24px;">📦</div>
                        <h1 style="margin:12px 0 4px;font-size:22px;color:#111827;">New Order</h1>
                        <p style="margin:0;color:#6b7280;font-size:14px;">${refId} — ${total}</p>
                    </div>
                    <div style="background:#f9fafb;border-radius:8px;padding:16px;margin-bottom:16px;">
                        <p style="margin:0;font-size:14px;color:#111827;"><strong>Items:</strong> ${itemsSummary}</p>
                        <p style="margin:8px 0 0;font-size:14px;color:#111827;"><strong>Total:</strong> ${total}</p>
                    </div>
                    <div style="background:#f0f9ff;border-radius:8px;padding:16px;">
                        <h3 style="margin:0 0 8px;font-size:14px;color:#0c4a6e;">Customer</h3>
                        <p style="margin:2px 0;font-size:14px;color:#111827;"><strong>${data.customerName}</strong></p>
                        <p style="margin:2px 0;font-size:14px;color:#111827;">📧 ${data.customerEmail}</p>
                        ${data.customerPhone ? `<p style="margin:2px 0;font-size:14px;color:#111827;">📱 ${data.customerPhone}</p>` : ''}
                        ${addressHtml}
                    </div>
                    <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:16px;margin-top:16px;">
                        <h3 style="margin:0 0 8px;color:#92400e;font-size:14px;">Action Required</h3>
                        <p style="margin:0;color:#78350f;font-size:14px;">Please reach out to the customer to collect payment and process this order.</p>
                    </div>
                    ${portalButton}
                    <p style="margin-top:24px;font-size:12px;color:#9ca3af;text-align:center;">Powered by Keystone Web Design</p>
                </div>`,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send vendor order notification:', error);
        return { success: false, error };
    }
}

/**
 * Notify the site owner about vendor order(s) within a split order.
 */
export async function sendOwnerVendorOrderNotification(data: {
    parentOrderId: string;
    childOrders: Array<{
        orderId: string;
        vendorName: string;
        items: Array<{ name: string; price_cents: number; qty: number }>;
        subtotalCents: number;
        paymentMethod: string;
        status: string;
    }>;
    customerName: string;
    customerEmail: string;
    currency: string;
    ownerEmail: string;
    siteName?: string;
}) {
    try {
        const refId = `ORDER-${data.parentOrderId.slice(0, 8).toUpperCase()}`;

        const ordersHtml = data.childOrders.map(co => {
            const coTotal = `$${(co.subtotalCents / 100).toFixed(2)}`;
            const itemsList = co.items.map(i => `${i.qty}x ${i.name}`).join(', ');
            const statusColor = co.status === 'pending_external' ? '#92400e' : co.status === 'confirmed' ? '#166534' : '#1e40af';
            const statusBg = co.status === 'pending_external' ? '#fef3c7' : co.status === 'confirmed' ? '#dcfce7' : '#dbeafe';
            const statusLabel = co.status === 'pending_external' ? 'Pending External Payment' : co.status.charAt(0).toUpperCase() + co.status.slice(1);
            const paymentLabel = co.paymentMethod === 'external' ? 'External (vendor handles)' : co.paymentMethod === 'stripe' ? 'Stripe' : co.paymentMethod;

            return `<div style="background:#f9fafb;border-radius:8px;padding:12px;margin-bottom:8px;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                    <strong style="font-size:14px;color:#111827;">${co.vendorName}</strong>
                    <span style="background:${statusBg};color:${statusColor};font-size:11px;padding:2px 8px;border-radius:4px;">${statusLabel}</span>
                </div>
                <p style="margin:0;font-size:13px;color:#6b7280;">${itemsList} — ${coTotal}</p>
                <p style="margin:4px 0 0;font-size:12px;color:#9ca3af;">Payment: ${paymentLabel}</p>
            </div>`;
        }).join('');

        await resend.emails.send({
            from: 'Keystone Web Design <orders@keystoneweb.ca>',
            to: data.ownerEmail,
            subject: `Split Order Summary — ${refId} from ${data.customerName}`,
            html: `
                <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:500px;margin:0 auto;">
                    <div style="text-align:center;padding:24px 0;">
                        <div style="width:48px;height:48px;background:#e0e7ff;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:24px;">📋</div>
                        <h1 style="margin:12px 0 4px;font-size:22px;color:#111827;">Split Order Summary</h1>
                        <p style="margin:0;color:#6b7280;font-size:14px;">${refId} — ${data.customerName} (${data.customerEmail})</p>
                    </div>
                    <p style="font-size:14px;color:#374151;margin-bottom:12px;">This order has been split across multiple fulfillment sources:</p>
                    ${ordersHtml}
                    <p style="margin-top:24px;font-size:12px;color:#9ca3af;text-align:center;">Powered by Keystone Web Design</p>
                </div>`,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send owner vendor order notification:', error);
        return { success: false, error };
    }
}

/**
 * Notify the site owner when a vendor updates an order status via the portal.
 */
export async function sendVendorOrderStatusUpdate(data: {
    orderId: string;
    vendorName: string;
    newStatus: string;
    newPaymentStatus: string;
    customerName: string;
    items: Array<{ name: string; price_cents: number; qty: number }>;
    ownerEmail: string;
    siteName?: string;
}) {
    try {
        const refId = `ORDER-${data.orderId.slice(0, 8).toUpperCase()}`;
        const itemsSummary = data.items.map(i => `${i.qty}x ${i.name}`).join(', ');

        await resend.emails.send({
            from: 'Keystone Web Design <orders@keystoneweb.ca>',
            to: data.ownerEmail,
            subject: `Vendor Update — ${data.vendorName} updated ${refId}`,
            html: `
                <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:500px;margin:0 auto;">
                    <div style="text-align:center;padding:24px 0;">
                        <div style="width:48px;height:48px;background:#dcfce7;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:24px;">🔔</div>
                        <h1 style="margin:12px 0 4px;font-size:22px;color:#111827;">Vendor Order Update</h1>
                        <p style="margin:0;color:#6b7280;font-size:14px;">${data.vendorName} updated ${refId}</p>
                    </div>
                    <div style="background:#f9fafb;border-radius:8px;padding:16px;">
                        <p style="margin:0;font-size:14px;color:#111827;"><strong>Customer:</strong> ${data.customerName}</p>
                        <p style="margin:4px 0;font-size:14px;color:#111827;"><strong>Items:</strong> ${itemsSummary}</p>
                        <p style="margin:4px 0;font-size:14px;color:#111827;"><strong>Status:</strong> ${data.newStatus}</p>
                        <p style="margin:4px 0;font-size:14px;color:#111827;"><strong>Payment:</strong> ${data.newPaymentStatus}</p>
                    </div>
                    <p style="margin-top:24px;font-size:12px;color:#9ca3af;text-align:center;">Powered by Keystone Web Design</p>
                </div>`,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send vendor order status update:', error);
        return { success: false, error };
    }
}

/**
 * Notify the customer when a vendor updates their order (e.g., payment collected, shipped).
 */
export async function sendVendorOrderCustomerUpdate(data: {
    orderId: string;
    vendorName: string;
    customerName: string;
    customerEmail: string;
    items: Array<{ name: string; price_cents: number; qty: number }>;
    status: string;
    paymentStatus: string;
    siteName?: string;
    logoUrl?: string;
    overrides?: EmailOverrides;
}) {
    try {
        const refId = `ORDER-${data.orderId.slice(0, 8).toUpperCase()}`;
        const itemsSummary = data.items.map(i => `${i.qty}x ${i.name}`).join(', ');

        const statusMessage = data.paymentStatus === 'paid'
            ? 'Payment has been received and your order is being processed.'
            : data.status === 'shipped'
                ? 'Your order has been shipped!'
                : data.status === 'completed'
                    ? 'Your order has been completed.'
                    : `Your order status has been updated to: ${data.status}`;

        const vendorUpdateSubject = data.overrides?.subject || `Order Update — ${refId}`;
        const vendorUpdateHeading = data.overrides?.heading || 'Order Update';

        await resend.emails.send({
            from: `${data.siteName || 'Keystone Web Design'} <orders@keystoneweb.ca>`,
            to: data.customerEmail,
            subject: vendorUpdateSubject,
            html: `
                <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:500px;margin:0 auto;">
                    ${buildEmailLogoHeader({ logoUrl: data.logoUrl, fallbackEmoji: '✅', fallbackBg: '#dcfce7', heading: vendorUpdateHeading, subheading: data.overrides?.subheading || refId })}
                    <div style="background:#dcfce7;border-radius:8px;padding:14px;margin-bottom:16px;">
                        <p style="margin:0;color:#166534;font-size:14px;text-align:center;">${statusMessage}</p>
                    </div>
                    <div style="background:#f9fafb;border-radius:8px;padding:16px;">
                        <p style="margin:0;font-size:14px;color:#111827;"><strong>Items:</strong> ${itemsSummary}</p>
                        <p style="margin:4px 0;font-size:13px;color:#6b7280;">Fulfilled by: ${data.vendorName}</p>
                    </div>
                    <p style="margin-top:16px;font-size:12px;color:#9ca3af;text-align:center;">Ref: ${refId}</p>
                    ${buildEmailFooter(data.siteName, data.overrides?.footerText)}
                </div>`,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send vendor order customer update:', error);
        return { success: false, error };
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Support Request Emails
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Tell ops people, at their login address, that mail has arrived in the ops panel.
 */
export async function sendSupportRequestNotification(data: {
    fromName: string | null;
    fromEmail: string;
    subject: string;
    bodyPreview: string | null;
    /** The @keystoneweb.ca address it was sent to. */
    mailbox?: string | null;
}, adminEmails: string[]) {
    if (!adminEmails.length) return { success: true };

    try {
        const displayName = escapeEmailHtml(data.fromName ? `${data.fromName} <${data.fromEmail}>` : data.fromEmail);
        const mailbox = escapeEmailHtml(data.mailbox || 'support@keystoneweb.ca');
        const preview = data.bodyPreview
            ? `<div style="background:#f9fafb;border-radius:8px;padding:16px;margin-top:16px;">
                <p style="margin:0;font-size:14px;color:#374151;white-space:pre-wrap;line-height:1.5;">${escapeEmailHtml(data.bodyPreview)}</p>
               </div>`
            : '';

        await resend.emails.send({
            from: 'Keystone Web Design <support@keystoneweb.ca>',
            to: adminEmails,
            subject: `New email — ${data.subject}`,
            html: `
                <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:500px;margin:0 auto;">
                    <div style="text-align:center;padding:24px 0;">
                        <div style="width:48px;height:48px;background:#fef3c7;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:24px;">📬</div>
                        <h1 style="margin:12px 0 4px;font-size:22px;color:#111827;">New email</h1>
                        <p style="margin:0;color:#6b7280;font-size:14px;">Sent to ${mailbox}. Reply from the ops panel.</p>
                    </div>
                    <div style="background:#f0f9ff;border-radius:8px;padding:16px;">
                        <table style="width:100%;border-collapse:collapse;font-size:14px;">
                            <tr><td style="padding:4px 0;color:#6b7280;width:60px;">From</td><td style="padding:4px 0;font-weight:600;color:#111827;">${displayName}</td></tr>
                            <tr><td style="padding:4px 0;color:#6b7280;">Subject</td><td style="padding:4px 0;font-weight:600;color:#111827;">${escapeEmailHtml(data.subject)}</td></tr>
                        </table>
                    </div>
                    ${preview}
                    <div style="text-align:center;margin-top:20px;">
                        <a href="https://ops.keystoneweb.ca/support" style="display:inline-block;background:#111827;color:#fff;text-decoration:none;padding:10px 24px;border-radius:6px;font-size:14px;font-weight:600;">Open in the ops panel</a>
                    </div>
                    <p style="margin-top:24px;font-size:12px;color:#9ca3af;text-align:center;">Powered by Keystone Web Design</p>
                </div>
            `,
        });

        return { success: true };
    } catch (error) {
        console.error('Failed to send support request notification email:', error);
        return { success: false, error };
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Contact Form Emails
// ═══════════════════════════════════════════════════════════════════════════════

interface ContactEmailData {
    siteName: string;
    customerName: string;
    customerEmail: string;
    customerPhone?: string;
    message: string;
    submissionId?: string;
    siteId?: string;
    sourceType?: string;
    metadata?: Record<string, unknown> | null;
    /** Inbox address that received this message — used to deep-link the right inbox tab. */
    inboxAddressId?: string | null;
    /** When supplied, replaces the message body in the email so owner can preview without opening admin. */
    previewBody?: string | null;
    subject?: string | null;
}

function escapeEmailHtml(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function formatQuoteCentsForEmail(cents: unknown, currency: unknown): string {
    const amount = typeof cents === 'number' ? cents : Number(cents || 0);
    const code = typeof currency === 'string' && currency ? currency : 'CAD';
    return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: code,
        minimumFractionDigits: Math.abs(amount) % 100 === 0 ? 0 : 2,
        maximumFractionDigits: 2,
    }).format(amount / 100);
}

function isEmailRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toEmailRecord(value: unknown): Record<string, unknown> {
    return isEmailRecord(value) ? value : {};
}

function readEmailString(value: unknown, fallback: string): string {
    return typeof value === 'string' && value.length > 0 ? value : fallback;
}

function numberEmailValue(value: unknown): number {
    const numeric = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(numeric) ? numeric : 0;
}

function buildEstimateQuoteOwnerSummaryHtml(metadata: Record<string, unknown> | null | undefined): string {
    const result = toEmailRecord(metadata?.quoteResult);
    if (Object.keys(result).length === 0) return '';
    const settings = toEmailRecord(metadata?.estimateQuoteSettings);
    const currency = readEmailString(result.currency, readEmailString(metadata?.estimate_currency, 'CAD'));
    const displayText = readEmailString(
        metadata?.quoteDisplayText,
        readEmailString(result.displayMode, '') === 'hidden'
            ? 'Request quote'
            : formatQuoteCentsForEmail(result.totalCents, currency),
    );
    const lineItems = Array.isArray(result.lineItems) ? result.lineItems.filter(isEmailRecord) : [];
    const rules = Array.isArray(settings.pricingRules) ? settings.pricingRules.filter(isEmailRecord) : [];
    const triggeredRuleNames = Array.isArray(result.triggeredRuleIds)
        ? result.triggeredRuleIds.map(String).map((id) => readEmailString(rules.find((rule) => rule.id === id)?.name, id))
        : [];
    const tracking = toEmailRecord(metadata?.tracking);
    const trackingRows = ([
        ['UTM source', tracking.utm_source],
        ['UTM medium', tracking.utm_medium],
        ['UTM campaign', tracking.utm_campaign],
        ['UTM term', tracking.utm_term],
        ['UTM content', tracking.utm_content],
        ['Landing page', tracking.landingPageUrl],
        ['Referrer', tracking.referrer],
        ['Current page', tracking.currentPageUrl],
    ] as Array<[string, unknown]>).filter(([, value]) => value);

    return `
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:16px;margin-bottom:16px;">
            <p style="margin:0 0 4px;font-size:12px;color:#475569;font-weight:700;text-transform:uppercase;letter-spacing:.05em;">Calculated quote</p>
            <p style="margin:0;font-size:26px;font-weight:800;color:#0f172a;">${escapeEmailHtml(displayText)}</p>
            ${metadata?.serverCalculated ? `<p style="margin:6px 0 0;font-size:12px;color:#047857;font-weight:600;">Validated server-side</p>` : ''}
            ${lineItems.length ? `
            <table style="width:100%;border-collapse:collapse;margin-top:14px;font-size:13px;">
                ${lineItems.filter((item) => item.type !== 'deposit').map((item) => `
                <tr>
                    <td style="padding:6px 8px 6px 0;border-top:1px solid #e2e8f0;color:#475569;">${escapeEmailHtml(item.label)}</td>
                    <td style="padding:6px 0;border-top:1px solid #e2e8f0;color:#0f172a;font-weight:700;text-align:right;">${formatQuoteCentsForEmail(item.amountCents, currency)}</td>
                </tr>
                `).join('')}
                ${numberEmailValue(result.depositCents) > 0 ? `
                <tr>
                    <td style="padding:6px 8px 6px 0;border-top:1px solid #e2e8f0;color:#047857;">Deposit due</td>
                    <td style="padding:6px 0;border-top:1px solid #e2e8f0;color:#047857;font-weight:700;text-align:right;">${formatQuoteCentsForEmail(result.depositCents, currency)}</td>
                </tr>
                ` : ''}
            </table>` : ''}
            ${triggeredRuleNames.length ? `
            <div style="margin-top:14px;">
                <p style="margin:0 0 6px;font-size:12px;color:#475569;font-weight:700;text-transform:uppercase;letter-spacing:.05em;">Triggered pricing rules</p>
                <p style="margin:0;font-size:13px;color:#0f172a;">${triggeredRuleNames.map(escapeEmailHtml).join(', ')}</p>
            </div>` : ''}
            ${trackingRows.length ? `
            <div style="margin-top:14px;">
                <p style="margin:0 0 6px;font-size:12px;color:#475569;font-weight:700;text-transform:uppercase;letter-spacing:.05em;">Attribution</p>
                <table style="width:100%;border-collapse:collapse;font-size:12px;">
                    ${trackingRows.map(([label, value]) => `
                    <tr>
                        <td style="padding:4px 8px 4px 0;color:#64748b;width:34%;">${escapeEmailHtml(label)}</td>
                        <td style="padding:4px 0;color:#0f172a;word-break:break-word;">${escapeEmailHtml(value)}</td>
                    </tr>
                    `).join('')}
                </table>
            </div>` : ''}
        </div>
    `;
}

export async function sendEstimateQuoteCustomerConfirmation(data: {
    siteName: string;
    customerName: string;
    customerEmail: string;
    metadata: Record<string, unknown>;
    settings: unknown;
    result: unknown;
    submissionId?: string;
}) {
    try {
        const settings = toEmailRecord(data.settings);
        const result = toEmailRecord(data.result);
        const notifications = toEmailRecord(settings.notifications);
        const display = toEmailRecord(settings.display);
        const success = toEmailRecord(settings.success);
        const subject = readEmailString(notifications.customerEmailSubject, 'We received your quote request');
        const currency = readEmailString(result.currency, readEmailString(settings.currency, 'CAD'));
        const isHiddenQuote = readEmailString(result.displayMode, '') === 'hidden';
        const displayText = readEmailString(
            data.metadata.quoteDisplayText,
            isHiddenQuote
                ? 'Request quote'
                : formatQuoteCentsForEmail(result.totalCents, currency),
        );
        const lineItems = Array.isArray(result.lineItems) ? result.lineItems.filter(isEmailRecord) : [];
        const disclaimer = readEmailString(display.disclaimer, readEmailString(display.quoteExpirationText, ''));
        const thankYou = readEmailString(success.message, 'Thank you. We received your quote request and will follow up shortly.');
        const fieldRows = Array.isArray(data.metadata.fields) ? data.metadata.fields.filter(isEmailRecord) : [];

        const summarySection = isHiddenQuote
            ? (fieldRows.length ? `
                <div style="background:#f9fafb;border-radius:10px;padding:18px;margin-bottom:16px;">
                    <p style="margin:0 0 10px;font-size:12px;color:#64748b;font-weight:700;text-transform:uppercase;letter-spacing:.05em;">Your request</p>
                    <table style="width:100%;border-collapse:collapse;font-size:14px;">
                        ${fieldRows.map((f) => `
                        <tr>
                            <td style="padding:6px 8px 6px 0;color:#6b7280;font-weight:500;border-bottom:1px solid #f3f4f6;width:40%;">${escapeEmailHtml(f.label)}</td>
                            <td style="padding:6px 0;color:#111827;border-bottom:1px solid #f3f4f6;">${f.value != null ? escapeEmailHtml(String(f.value)) : '—'}${f.unit ? ` ${escapeEmailHtml(String(f.unit))}` : ''}</td>
                        </tr>
                        `).join('')}
                    </table>
                </div>` : '')
            : `
                <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:18px;margin-bottom:16px;text-align:center;">
                    <p style="margin:0 0 4px;font-size:12px;color:#64748b;font-weight:700;text-transform:uppercase;letter-spacing:.05em;">Quote summary</p>
                    <p style="margin:0;font-size:28px;font-weight:800;color:#0f172a;">${escapeEmailHtml(displayText)}</p>
                    ${numberEmailValue(result.depositCents) > 0 ? `<p style="margin:8px 0 0;font-size:14px;color:#047857;font-weight:700;">Deposit: ${formatQuoteCentsForEmail(result.depositCents, currency)}</p>` : ''}
                </div>
                ${display.showLineItems !== false && lineItems.length ? `
                <table style="width:100%;border-collapse:collapse;margin-bottom:16px;font-size:14px;">
                    ${lineItems.filter((item) => item.type !== 'deposit').map((item) => `
                    <tr>
                        <td style="padding:8px 8px 8px 0;border-bottom:1px solid #f1f5f9;color:#475569;">${escapeEmailHtml(item.label)}</td>
                        <td style="padding:8px 0;border-bottom:1px solid #f1f5f9;color:#111827;font-weight:700;text-align:right;">${formatQuoteCentsForEmail(item.amountCents, currency)}</td>
                    </tr>
                    `).join('')}
                </table>` : ''}`;

        await resend.emails.send({
            from: `${data.siteName || 'Keystone Web Design'} <contact@keystoneweb.ca>`,
            to: data.customerEmail,
            subject,
            html: `
                <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px 0;">
                    <div style="text-align:center;padding-bottom:20px;border-bottom:1px solid #e5e7eb;margin-bottom:20px;">
                        <h1 style="margin:0 0 6px;font-size:22px;color:#111827;">${escapeEmailHtml(data.siteName)}</h1>
                        <p style="margin:0;color:#6b7280;font-size:14px;">${escapeEmailHtml(thankYou)}</p>
                    </div>
                    ${summarySection}
                    ${disclaimer ? `<p style="margin:0 0 16px;font-size:12px;line-height:1.6;color:#64748b;">${escapeEmailHtml(disclaimer)}</p>` : ''}
                    <p style="margin:0;font-size:13px;color:#6b7280;text-align:center;">Questions? Reply to this email or contact ${escapeEmailHtml(data.siteName)} directly.</p>
                    ${data.submissionId ? `<p style="margin-top:18px;font-size:10px;color:#cbd5e1;text-align:center;">ref:${escapeEmailHtml(data.submissionId)}</p>` : ''}
                </div>
            `,
        });

        return { success: true };
    } catch (error) {
        console.error('Failed to send estimate quote customer email:', error);
        return { success: false, error };
    }
}

/**
 * Send new contact form notification email to the business owner
 */
export async function sendContactFormNotification(data: ContactEmailData, ownerEmail: string) {
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://www.keystoneweb.ca';
    const inboxParams = new URLSearchParams();
    if (data.siteId) inboxParams.set('siteId', data.siteId);
    if (data.inboxAddressId) inboxParams.set('addressId', data.inboxAddressId);
    if (data.submissionId) inboxParams.set('messageId', data.submissionId);
    const replyLink = data.siteId
        ? `${baseUrl}/admin/inbox?${inboxParams.toString()}`
        : null;
    const previewSnippet = (data.previewBody ?? data.message ?? '').slice(0, 800);
    const escapedPreview = previewSnippet
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\n/g, '<br>');
    const estimateSummaryHtml = data.sourceType === 'estimate_form'
        ? buildEstimateQuoteOwnerSummaryHtml(data.metadata)
        : '';
    const estimateFieldRows = data.sourceType === 'estimate_form' && Array.isArray(data.metadata?.fields)
        ? data.metadata.fields.filter(isEmailRecord)
        : [];

    // Build the per-thread reply address so the owner can hit Reply in their
    // own email client and have it delivered straight back to the customer.
    // submissionId is the threadId at this call site (set by the inbound webhook
    // and the public contact form route).
    const replyToAddress = data.submissionId
        ? buildOwnerReplyAddress(data.submissionId)
        : undefined;

    // Gmail threads messages by (sender, recipient, normalized subject). If we
    // use the same subject for every notification they all collapse into one
    // thread in the owner's inbox. Including the customer's name (and site)
    // gives each conversation its own thread, while replies on the same
    // submission keep the same subject and continue to thread correctly.
    const customerLabel = data.customerName?.trim() || data.customerEmail?.trim() || 'someone';
    const ownerSubject = data.sourceType === 'estimate_form'
        ? `New Estimate Request from ${customerLabel} — ${data.siteName}`
        : `New Message from ${customerLabel} — ${data.siteName}`;

    try {
        await resend.emails.send({
            from: 'Keystone Web Design <contact@keystoneweb.ca>',
            to: ownerEmail,
            replyTo: replyToAddress,
            subject: ownerSubject,
            html: `
                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 500px; margin: 0 auto; padding: 24px 0;">
                    <!-- Keystone branding -->
                    <div style="text-align: center; padding-bottom: 24px; border-bottom: 1px solid #e5e7eb; margin-bottom: 24px;">
                        <img style="width: 180px;" src="https://www.keystoneweb.ca/assets/logo/keystone-logo.png" alt="Keystone Web" />
                    </div>

                    <div style="text-align: center; padding-bottom: 20px;">
                        <h1 style="margin: 0 0 4px; font-size: 22px; color: #111827;">${data.sourceType === 'estimate_form' ? 'New Estimate Request' : 'New Message'}</h1>
                        <p style="margin: 0; color: #6b7280; font-size: 14px;">Someone reached out from <strong>${data.siteName}</strong></p>
                    </div>

                    ${estimateSummaryHtml}

                    ${data.sourceType === 'estimate_form' && data.metadata?.estimate_shown ? `
                    <div style="background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 8px; padding: 16px; margin-bottom: 16px; text-align: center;">
                        <p style="margin: 0 0 4px; font-size: 12px; color: #047857; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em;">Estimate Shown to Visitor</p>
                        <p style="margin: 0; font-size: 24px; font-weight: 700; color: #065f46;">
                            ${formatQuoteCentsForEmail(data.metadata.estimate_low_cents, data.metadata.estimate_currency)}
                            &ndash;
                            ${formatQuoteCentsForEmail(data.metadata.estimate_high_cents, data.metadata.estimate_currency)}
                        </p>
                    </div>
                    ` : ''}

                    ${data.sourceType === 'estimate_form' && estimateFieldRows.length ? `
                    <div style="background: #f9fafb; border-radius: 8px; padding: 16px; margin-bottom: 16px;">
                        <h3 style="margin: 0 0 10px; font-size: 13px; color: #6b7280; text-transform: uppercase; letter-spacing: 0.05em;">Form Details</h3>
                        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
                            ${estimateFieldRows.map((f) => `
                            <tr>
                                <td style="padding: 6px 8px 6px 0; color: #6b7280; font-weight: 500; border-bottom: 1px solid #f3f4f6; width: 40%;">${escapeEmailHtml(f.label)}</td>
                                <td style="padding: 6px 0; color: #111827; border-bottom: 1px solid #f3f4f6;">${f.value != null ? String(f.value) : '—'}${f.unit ? ` ${f.unit}` : ''}</td>
                            </tr>
                            `).join('')}
                        </table>
                    </div>
                    ` : `
                    <div style="background: #f9fafb; border-left: 3px solid #dc2626; border-radius: 0 8px 8px 0; padding: 16px 18px; margin-bottom: 16px;">
                        ${data.subject ? `<p style="margin: 0 0 8px; font-size: 13px; color: #4b5563; font-weight: 600;">${data.subject.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>` : ''}
                        <p style="margin: 0; font-size: 15px; color: #111827; white-space: pre-wrap; line-height: 1.55;">${escapedPreview}${previewSnippet.length < (data.previewBody ?? data.message ?? '').length ? '…' : ''}</p>
                    </div>
                    `}

                    <div style="background: #f0f9ff; border-radius: 8px; padding: 16px; margin-bottom: 20px;">
                        <h3 style="margin: 0 0 8px; font-size: 14px; color: #0c4a6e;">Contact Details</h3>
                        <p style="margin: 2px 0; font-size: 14px; color: #111827;"><strong>${data.customerName}</strong></p>
                        <p style="margin: 2px 0; font-size: 14px; color: #111827;">📧 <a href="mailto:${data.customerEmail}" style="color: #0284c7;">${data.customerEmail}</a></p>
                        ${data.customerPhone ? `<p style="margin: 2px 0; font-size: 14px; color: #111827;">📱 <a href="tel:${data.customerPhone}" style="color: #0284c7;">${data.customerPhone}</a></p>` : ''}
                    </div>

                    ${replyToAddress ? `
                    <div style="background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px; padding: 14px 16px; margin-bottom: 16px; text-align: center;">
                        <p style="margin: 0; font-size: 14px; color: #374151; line-height: 1.5;">
                            <strong>Reply to this email</strong> to respond directly to <strong>${data.customerName}</strong>.
                        </p>
                        <p style="margin: 4px 0 0; font-size: 12px; color: #9ca3af;">Your reply will be delivered to ${data.customerEmail} and threaded in Keystone.</p>
                    </div>
                    ` : ''}

                    ${replyLink ? `
                    <div style="text-align: center; margin-bottom: 24px;">
                        <a href="${replyLink}" style="display: inline-block; background: #111827; color: #ffffff; text-decoration: none; font-size: 14px; font-weight: 600; padding: 12px 28px; border-radius: 8px;">
                            Open in Keystone
                        </a>
                        <p style="margin: 8px 0 0; font-size: 12px; color: #9ca3af;">View the full conversation, AI analysis, and reply with rich formatting</p>
                    </div>
                    ` : ''}

                    <p style="margin-top: 24px; font-size: 12px; color: #9ca3af; text-align: center;">
                        Powered by <a href="https://www.keystoneweb.ca" style="color: #9ca3af;">Keystone Web Design</a>
                    </p>
                </div>
            `,
        });

        return { success: true };
    } catch (error) {
        console.error('Failed to send contact notification email:', error);
        return { success: false, error };
    }
}

/**
 * Send a reply from the site owner (or AI) back to a contact form submitter.
 * `fromAddress` should be a verified Resend sender (e.g. contact@keystoneweb.ca).
 */
export async function sendContactReplyEmail(data: {
    toEmail: string;
    toName: string;
    fromAddress: string;   // verified sender address
    fromName: string;      // display name, e.g. business name
    replyText: string;
    originalMessage: string;
    submissionId: string;  // used as a thread reference token
    replyToAddress?: string; // override Reply-To (e.g. subdomain@kswd.ca for threaded replies)
    subject?: string;      // override the auto-generated subject
    headers?: Record<string, string>; // extra RFC-822 headers (Message-ID, In-Reply-To, References)
}) {
    try {
        const { data: sent, error } = await resend.emails.send({
            from: `${data.fromName} <${data.fromAddress}>`,
            to: data.toEmail,
            replyTo: data.replyToAddress || data.fromAddress,
            subject: data.subject || `Re: Your message to ${data.fromName}`,
            headers: data.headers,
            html: `
                <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:0 auto;">
                    <div style="background:#f9fafb;border-left:4px solid #dc2626;padding:16px 20px;border-radius:0 8px 8px 0;margin-bottom:24px;">
                        <p style="margin:0;font-size:15px;color:#111827;line-height:1.6;">${data.replyText.replace(/\n/g, '<br>')}</p>
                    </div>
                    <hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0;" />
                    <p style="font-size:12px;color:#9ca3af;margin:0 0 8px;">Your original message:</p>
                    <blockquote style="margin:0;padding:12px 16px;background:#f3f4f6;border-radius:6px;font-size:13px;color:#6b7280;line-height:1.6;">
                        ${data.originalMessage.replace(/\n/g, '<br>')}
                    </blockquote>
                    <p style="margin-top:24px;font-size:11px;color:#d1d5db;text-align:center;">
                        ref:${data.submissionId}
                    </p>
                </div>
            `,
        });

        if (error) {
            console.error('Failed to send contact reply email:', error);
            return { success: false, error };
        }

        return { success: true, messageId: sent?.id };
    } catch (error) {
        console.error('Failed to send contact reply email:', error);
        return { success: false, error };
    }
}

/**
 * Generic outbound email helper for the admin email client (Compose + thread
 * replies). Sends pre-sanitized HTML directly with optional RFC-822 threading
 * headers. Returns the Resend message id on success.
 */
export async function sendComposedEmail(opts: {
    from: string;            // already formatted "Name <addr>"
    replyTo: string;
    to: string[];
    cc?: string[];
    bcc?: string[];
    subject: string;
    html: string;            // sanitized
    plainText?: string;
    headers?: Record<string, string>;
}) {
    try {
        const { data: sent, error } = await resend.emails.send({
            from: opts.from,
            to: opts.to,
            cc: opts.cc?.length ? opts.cc : undefined,
            bcc: opts.bcc?.length ? opts.bcc : undefined,
            replyTo: opts.replyTo,
            subject: opts.subject,
            html: opts.html,
            text: opts.plainText,
            headers: opts.headers,
        });

        if (error) {
            console.error('[sendComposedEmail] Resend error:', error);
            return { success: false as const, error };
        }
        return { success: true as const, messageId: sent?.id ?? null };
    } catch (error) {
        console.error('[sendComposedEmail] Exception:', error);
        return { success: false as const, error };
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Subscription Emails
// ═══════════════════════════════════════════════════════════════════════════════

export async function sendSubscriptionPurchaseEmail(data: {
    customerEmail: string;
    customerName?: string;
    planName: string;
    loginUrl: string;
}) {
    try {
        await resend.emails.send({
            from: 'Keystone Web Design <noreply@keystoneweb.ca>',
            to: data.customerEmail,
            subject: `Subscription Confirmed — ${data.planName}`,
            html: `
                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 500px; margin: 0 auto; background: #ffffff;">
                    <!-- Header bar -->
                    <div style="background: #fe4545; height: 4px; border-radius: 4px 4px 0 0;"></div>

                    <!-- Body -->
                    <div style="padding: 40px 32px;">
                        <!-- Logo wordmark -->
                        <img style="width:200px; margin-bottom:32px;" src="https://www.keystoneweb.ca/assets/logo/keystone-logo.png" alt="Keystone Web" />

                        <!-- Heading -->
                        <h1 style="margin: 0 0 8px; font-size: 24px; font-weight: 700; color: #171717; letter-spacing: -0.02em;">Subscription Confirmed</h1>
                        <p style="margin: 0 0 28px; font-size: 15px; color: #6b7280; line-height: 1.6;">
                            Thanks for subscribing${data.customerName ? `, ${data.customerName}` : ''}! Your <strong>${data.planName}</strong> subscription is now active.
                        </p>

                        <!-- CTA Button -->
                        <a href="${data.loginUrl}" style="display: inline-block; background: #fe4545; color: #ffffff; text-decoration: none; font-size: 15px; font-weight: 600; padding: 13px 28px; border-radius: 8px; letter-spacing: 0.01em;">
                            Go to Dashboard →
                        </a>

                        <!-- Divider -->
                        <div style="border-top: 1px solid #f3f4f6; margin: 32px 0;"></div>

                        <!-- Security note -->
                        <p style="margin: 0 0 8px; font-size: 13px; color: #9ca3af; line-height: 1.6;">
                            If you have any questions or need help, just reply to this email to reach our support team.
                        </p>
                    </div>

                    <!-- Footer -->
                    <div style="padding: 16px 32px; background: #f9fafb; border-top: 1px solid #f3f4f6; border-radius: 0 0 4px 4px;">
                        <p style="margin: 0; font-size: 12px; color: #9ca3af; text-align: center;">
                            Powered by <strong style="color: #6b7280;">Keystone Web Design</strong>
                        </p>
                    </div>
                </div>
            `,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send subscription purchase email:', error);
        return { success: false, error };
    }
}

export async function sendSubscriptionCancelledEmail(data: {
    customerEmail: string;
    customerName?: string;
    planName: string;
}) {
    try {
        await resend.emails.send({
            from: 'Keystone Web Design <noreply@keystoneweb.ca>',
            to: data.customerEmail,
            subject: `Subscription Cancelled — ${data.planName}`,
            html: `
                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 500px; margin: 0 auto; background: #ffffff;">
                    <!-- Header bar -->
                    <div style="background: #fe4545; height: 4px; border-radius: 4px 4px 0 0;"></div>

                    <!-- Body -->
                    <div style="padding: 40px 32px;">
                        <!-- Logo wordmark -->
                        <img style="width:200px; margin-bottom:32px;" src="https://www.keystoneweb.ca/assets/logo/keystone-logo.png" alt="Keystone Web" />

                        <!-- Heading -->
                        <h1 style="margin: 0 0 8px; font-size: 24px; font-weight: 700; color: #171717; letter-spacing: -0.02em;">Subscription Cancelled</h1>
                        <p style="margin: 0 0 28px; font-size: 15px; color: #6b7280; line-height: 1.6;">
                            We've processed the cancellation of your <strong>${data.planName}</strong> plan. You'll retain access to your features until the end of your billing cycle.
                        </p>

                        <!-- CTA Button -->
                        <a href="https://keystoneweb.ca/settings" style="display: inline-block; background: #fe4545; color: #ffffff; text-decoration: none; font-size: 15px; font-weight: 600; padding: 13px 28px; border-radius: 8px; letter-spacing: 0.01em;">
                            Reactivate Subscription →
                        </a>

                        <!-- Divider -->
                        <div style="border-top: 1px solid #f3f4f6; margin: 32px 0;"></div>

                        <!-- Security note -->
                        <p style="margin: 0 0 8px; font-size: 13px; color: #9ca3af; line-height: 1.6;">
                            We're sorry to see you go. If you have a moment, we'd appreciate your feedback so we can improve. Just reply to this email.
                        </p>
                    </div>

                    <!-- Footer -->
                    <div style="padding: 16px 32px; background: #f9fafb; border-top: 1px solid #f3f4f6; border-radius: 0 0 4px 4px;">
                        <p style="margin: 0; font-size: 12px; color: #9ca3af; text-align: center;">
                            Powered by <strong style="color: #6b7280;">Keystone Web Design</strong>
                        </p>
                    </div>
                </div>
            `,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send subscription cancelled email:', error);
        return { success: false, error };
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Dunning / Failed-payment Emails
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Shared shell for failed-payment ("dunning") emails. Keeps the Keystone
 * wordmark + footer consistent with the other transactional emails while
 * letting each stage set its own accent colour, alert callout, and CTA.
 */
function dunningEmailShell(opts: {
    accent: string;          // hex for the top bar + CTA button
    heading: string;
    bodyHtml: string;        // inner paragraph(s)
    calloutHtml?: string;    // optional highlighted callout box
    calloutBg?: string;
    calloutBorder?: string;
    ctaLabel: string;
    ctaUrl: string;
    footnoteHtml?: string;
}): string {
    return `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 500px; margin: 0 auto; background: #ffffff;">
            <div style="background: ${opts.accent}; height: 4px; border-radius: 4px 4px 0 0;"></div>
            <div style="padding: 40px 32px;">
                <img style="width:200px; margin-bottom:32px;" src="https://www.keystoneweb.ca/assets/logo/keystone-logo.png" alt="Keystone Web" />
                <h1 style="margin: 0 0 8px; font-size: 24px; font-weight: 700; color: #171717; letter-spacing: -0.02em;">${opts.heading}</h1>
                <p style="margin: 0 0 24px; font-size: 15px; color: #6b7280; line-height: 1.6;">${opts.bodyHtml}</p>
                ${opts.calloutHtml ? `
                <div style="margin: 0 0 24px; padding: 14px 16px; background: ${opts.calloutBg ?? '#fffbeb'}; border: 1px solid ${opts.calloutBorder ?? '#fde68a'}; border-radius: 8px; font-size: 14px; color: #374151; line-height: 1.55;">
                    ${opts.calloutHtml}
                </div>` : ''}
                <a href="${opts.ctaUrl}" style="display: inline-block; background: ${opts.accent}; color: #ffffff; text-decoration: none; font-size: 15px; font-weight: 600; padding: 13px 28px; border-radius: 8px; letter-spacing: 0.01em;">
                    ${opts.ctaLabel} →
                </a>
                <div style="border-top: 1px solid #f3f4f6; margin: 32px 0;"></div>
                <p style="margin: 0; font-size: 13px; color: #9ca3af; line-height: 1.6;">
                    ${opts.footnoteHtml ?? 'Questions? Just reply to this email and our support team will help you out.'}
                </p>
            </div>
            <div style="padding: 16px 32px; background: #f9fafb; border-top: 1px solid #f3f4f6; border-radius: 0 0 4px 4px;">
                <p style="margin: 0; font-size: 12px; color: #9ca3af; text-align: center;">
                    Powered by <strong style="color: #6b7280;">Keystone Web Design</strong>
                </p>
            </div>
        </div>
    `;
}

/** Email #1 — immediate failure notice (sent on the first failed charge). */
export async function sendPaymentFailedEmail(data: {
    customerEmail: string;
    customerName?: string;
    planName: string;
    graceEndsAt: string; // human-readable date, e.g. "June 28, 2026"
    billingUrl: string;
    siteName?: string;
}) {
    try {
        await resend.emails.send({
            from: 'Keystone Web Design <noreply@keystoneweb.ca>',
            to: data.customerEmail,
            subject: `Action needed: your Keystone payment didn't go through`,
            html: dunningEmailShell({
                accent: '#f59e0b',
                heading: 'Your payment didn’t go through',
                bodyHtml: `Hi${data.customerName ? ` ${data.customerName}` : ''}, we couldn’t process the payment for your <strong>${data.planName}</strong> subscription. No need to worry — ${data.siteName ? `your site <strong>${data.siteName}</strong> is` : 'your site is'} still live, and we’ll automatically retry the charge.`,
                calloutHtml: `To avoid any interruption, please update your card before <strong>${data.graceEndsAt}</strong>. After that, your account moves to the Free plan and your Pro features pause.`,
                ctaLabel: 'Update payment method',
                ctaUrl: data.billingUrl,
            }),
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send payment failed email:', error);
        return { success: false, error };
    }
}

/** Email #2 — reminder during the retry window. */
export async function sendPaymentRetryReminderEmail(data: {
    customerEmail: string;
    customerName?: string;
    planName: string;
    graceEndsAt: string;
    billingUrl: string;
}) {
    try {
        await resend.emails.send({
            from: 'Keystone Web Design <noreply@keystoneweb.ca>',
            to: data.customerEmail,
            subject: `Reminder: update your card to keep Keystone Pro`,
            html: dunningEmailShell({
                accent: '#f59e0b',
                heading: 'Just a reminder about your payment',
                bodyHtml: `Hi${data.customerName ? ` ${data.customerName}` : ''}, we’ve tried your payment for <strong>${data.planName}</strong> a couple of times without success. It only takes about a minute to fix.`,
                calloutHtml: `Your Pro features (custom domain, extra published sites) will pause on <strong>${data.graceEndsAt}</strong> unless your card is updated.`,
                ctaLabel: 'Fix payment now',
                ctaUrl: data.billingUrl,
            }),
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send payment retry reminder email:', error);
        return { success: false, error };
    }
}

/** Email #3 — final notice (~48h before the grace period ends). */
export async function sendPaymentFinalNoticeEmail(data: {
    customerEmail: string;
    customerName?: string;
    planName: string;
    graceEndsAt: string;
    billingUrl: string;
}) {
    try {
        await resend.emails.send({
            from: 'Keystone Web Design <noreply@keystoneweb.ca>',
            to: data.customerEmail,
            subject: `Final notice: your Keystone Pro features pause soon`,
            html: dunningEmailShell({
                accent: '#dc2626',
                calloutBg: '#fef2f2',
                calloutBorder: '#fecaca',
                heading: 'Final notice on your subscription',
                bodyHtml: `Hi${data.customerName ? ` ${data.customerName}` : ''}, this is the last automatic attempt on your <strong>${data.planName}</strong> payment.`,
                calloutHtml: `If payment isn’t resolved by <strong>${data.graceEndsAt}</strong>, your account moves to the Free plan: custom-domain auto-renewal stops and you’ll be limited to one published site. Your site stays online, but Pro features turn off.`,
                ctaLabel: 'Keep my Pro plan',
                ctaUrl: data.billingUrl,
            }),
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send payment final notice email:', error);
        return { success: false, error };
    }
}

/** Email #4 — subscription lapsed to Free after payment couldn't be recovered. */
export async function sendSubscriptionLapsedEmail(data: {
    customerEmail: string;
    customerName?: string;
    planName: string;
    billingUrl: string;
    siteName?: string;
    domain?: string;
}) {
    try {
        await resend.emails.send({
            from: 'Keystone Web Design <noreply@keystoneweb.ca>',
            to: data.customerEmail,
            subject: `Your Keystone subscription has moved to Free`,
            html: dunningEmailShell({
                accent: '#dc2626',
                calloutBg: '#f9fafb',
                calloutBorder: '#e5e7eb',
                heading: 'Your subscription moved to Free',
                bodyHtml: `Hi${data.customerName ? ` ${data.customerName}` : ''}, your <strong>${data.planName}</strong> subscription was cancelled because we couldn’t process your payment.`,
                calloutHtml: `Good news: ${data.siteName ? `your site <strong>${data.siteName}</strong> is` : 'your site is'} still online${data.domain ? `, and your domain <strong>${data.domain}</strong> is yours` : ''} — it just won’t auto-renew while you’re on the Free plan. Re-subscribe any time to restore Pro features and domain auto-renewal.`,
                ctaLabel: 'Re-subscribe to Pro',
                ctaUrl: data.billingUrl,
            }),
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send subscription lapsed email:', error);
        return { success: false, error };
    }
}

/** Sent when a previously-failed payment is recovered and Pro is restored. */
export async function sendPaymentRecoveredEmail(data: {
    customerEmail: string;
    customerName?: string;
    planName: string;
    dashboardUrl: string;
}) {
    try {
        await resend.emails.send({
            from: 'Keystone Web Design <noreply@keystoneweb.ca>',
            to: data.customerEmail,
            subject: `You're all set — payment received`,
            html: dunningEmailShell({
                accent: '#16a34a',
                calloutBg: '#f0fdf4',
                calloutBorder: '#bbf7d0',
                heading: 'Payment received — you’re all set',
                bodyHtml: `Hi${data.customerName ? ` ${data.customerName}` : ''}, your payment for <strong>${data.planName}</strong> went through and your Pro plan is fully restored. Thanks for sticking with us!`,
                ctaLabel: 'Go to Dashboard',
                ctaUrl: data.dashboardUrl,
            }),
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send payment recovered email:', error);
        return { success: false, error };
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Auth Emails
// ═══════════════════════════════════════════════════════════════════════════════

export async function sendWelcomeEmail(data: {
    customerEmail: string;
    customerName?: string;
    loginUrl: string;
}) {
    try {
        await resend.emails.send({
            from: 'Keystone Web Design <noreply@keystoneweb.ca>',
            to: data.customerEmail,
            subject: `Welcome to Keystone Web Design`,
            html: `
                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 500px; margin: 0 auto; background: #ffffff;">
                    <!-- Header bar -->
                    <div style="background: #fe4545; height: 4px; border-radius: 4px 4px 0 0;"></div>

                    <!-- Body -->
                    <div style="padding: 40px 32px;">
                        <!-- Logo wordmark -->
                        <img style="width:200px; margin-bottom:32px;" src="https://www.keystoneweb.ca/assets/logo/keystone-logo.png" alt="Keystone Web" />

                        <!-- Heading -->
                        <h1 style="margin: 0 0 8px; font-size: 24px; font-weight: 700; color: #171717; letter-spacing: -0.02em;">Welcome to Keystone!</h1>
                        <p style="margin: 0 0 28px; font-size: 15px; color: #6b7280; line-height: 1.6;">
                            Hi${data.customerName ? ` ${data.customerName}` : ''}, thanks for creating an account with us. We're thrilled to have you on board! You can now log in to the dashboard to start exploring your account.
                        </p>

                        <!-- CTA Button -->
                        <a href="${data.loginUrl}" style="display: inline-block; background: #fe4545; color: #ffffff; text-decoration: none; font-size: 15px; font-weight: 600; padding: 13px 28px; border-radius: 8px; letter-spacing: 0.01em;">
                            Log in to Dashboard →
                        </a>

                        <!-- Divider -->
                        <div style="border-top: 1px solid #f3f4f6; margin: 32px 0;"></div>

                        <!-- Security note -->
                        <p style="margin: 0 0 8px; font-size: 13px; color: #9ca3af; line-height: 1.6;">
                            If you have any questions or need help, just reply to this email to reach our support team.
                        </p>
                    </div>

                    <!-- Footer -->
                    <div style="padding: 16px 32px; background: #f9fafb; border-top: 1px solid #f3f4f6; border-radius: 0 0 4px 4px;">
                        <p style="margin: 0; font-size: 12px; color: #9ca3af; text-align: center;">
                            Powered by <strong style="color: #6b7280;">Keystone Web Design</strong>
                        </p>
                    </div>
                </div>
            `,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send welcome email:', error);
        return { success: false, error };
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════════════════
// Site Transfer Emails
// ═══════════════════════════════════════════════════════════════════════════════

export async function sendSiteTransferEmail(data: {
    recipientEmail: string;
    senderName: string;
    senderEmail: string;
    siteName: string;
    transferUrl: string;
    includeDomain: boolean;
    domainName: string | null;
    recipientHasAccount: boolean;
    recipientHasPaidPlan: boolean;
}) {
    try {
        const domainRow = data.includeDomain && data.domainName
            ? `<tr><td style="padding: 6px 0; color: #6b7280;">Domain</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827; font-family: monospace;">${data.domainName}</td></tr>`
            : '';

        let instructionsHtml = '';
        if (!data.recipientHasAccount) {
            instructionsHtml = `
                <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 16px; margin-top: 16px;">
                    <h3 style="margin: 0 0 8px; color: #166534; font-size: 14px; font-weight: 700;">New to Keystone?</h3>
                    <p style="margin: 0; color: #166534; font-size: 13px; line-height: 1.6;">
                        Clicking the button below will guide you through creating your Keystone account and choosing a plan. You'll be publishing in minutes.
                    </p>
                    ${data.includeDomain && data.domainName ? `
                    <p style="margin: 10px 0 0; color: #166534; font-size: 13px; line-height: 1.6;">
                        <strong>Pro tip:</strong> Choose the <strong>Pro plan</strong> to keep <em>${data.domainName}</em> active and live on your new site.
                    </p>` : ''}
                </div>
            `;
        } else if (!data.recipientHasPaidPlan) {
            instructionsHtml = `
                <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 16px; margin-top: 16px;">
                    <h3 style="margin: 0 0 8px; color: #92400e; font-size: 14px; font-weight: 700;">Choose a plan to go live</h3>
                    <p style="margin: 0; color: #92400e; font-size: 13px; line-height: 1.6;">
                        You'll be asked to choose a plan after accepting — this gets your new site published.
                        ${data.includeDomain && data.domainName
                            ? ` Upgrade to <strong>Pro</strong> to activate <em>${data.domainName}</em> with your site.`
                            : ''}
                    </p>
                </div>
            `;
        } else {
            instructionsHtml = `
                <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 16px; margin-top: 16px;">
                    <p style="margin: 0; color: #1e40af; font-size: 13px; line-height: 1.6;">
                        You already have an active Keystone plan. Once you accept, the site will be added to your account immediately.
                    </p>
                </div>
            `;
        }

        const subject = data.recipientHasAccount
            ? `${data.senderName || data.senderEmail} is transferring a site to you on Keystone`
            : `Your new site is ready — ${data.senderName || data.senderEmail} sent it to you`;

        await resend.emails.send({
            from: 'Keystone Web Design <noreply@keystoneweb.ca>',
            to: data.recipientEmail,
            subject,
            html: `
                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 520px; margin: 0 auto; background: #ffffff;">
                    <!-- Red top bar -->
                    <div style="background: #fe4545; height: 4px; border-radius: 4px 4px 0 0;"></div>

                    <!-- Body -->
                    <div style="padding: 40px 32px;">
                        <!-- Logo -->
                        <img style="width:180px; margin-bottom:32px;" src="https://www.keystoneweb.ca/assets/logo/keystone-logo.png" alt="Keystone Web" />

                        <!-- Heading -->
                        <h1 style="margin: 0 0 8px; font-size: 22px; font-weight: 700; color: #171717; letter-spacing: -0.02em;">
                            ${data.recipientHasAccount ? 'A site is being transferred to you' : 'Your new site is ready to claim'}
                        </h1>
                        <p style="margin: 0 0 24px; font-size: 15px; color: #6b7280; line-height: 1.6;">
                            <strong style="color: #111827;">${data.senderName || data.senderEmail}</strong> is transferring their Keystone site to you.
                        </p>

                        <!-- Transfer details -->
                        <div style="background: #f9fafb; border-radius: 8px; padding: 16px; margin-bottom: 8px;">
                            <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
                                <tr><td style="padding: 6px 0; color: #6b7280;">Site</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${data.siteName}</td></tr>
                                <tr><td style="padding: 6px 0; color: #6b7280;">From</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${data.senderEmail}</td></tr>
                                ${domainRow}
                            </table>
                        </div>

                        ${instructionsHtml}

                        <!-- CTA -->
                        <div style="margin-top: 28px; text-align: center;">
                            <a href="${data.transferUrl}" style="display: inline-block; background: #fe4545; color: #ffffff; text-decoration: none; font-size: 15px; font-weight: 600; padding: 14px 32px; border-radius: 8px; letter-spacing: 0.01em;">
                                Claim Your Site →
                            </a>
                        </div>

                        <!-- Expiry note -->
                        <p style="margin-top: 20px; font-size: 12px; color: #9ca3af; text-align: center;">
                            This link expires in 7 days. If you didn't expect this, you can safely ignore this email.
                        </p>

                        <div style="border-top: 1px solid #f3f4f6; margin: 28px 0 0;"></div>
                        <p style="margin: 16px 0 0; font-size: 12px; color: #9ca3af; line-height: 1.6;">
                            Questions? Reply to this email or visit <a href="https://keystoneweb.ca" style="color: #6b7280;">keystoneweb.ca</a>.
                        </p>
                    </div>

                    <!-- Footer -->
                    <div style="padding: 16px 32px; background: #f9fafb; border-top: 1px solid #f3f4f6; border-radius: 0 0 4px 4px;">
                        <p style="margin: 0; font-size: 12px; color: #9ca3af; text-align: center;">
                            Powered by <strong style="color: #6b7280;">Keystone Web Design</strong>
                        </p>
                    </div>
                </div>
            `,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send site transfer email:', error);
        return { success: false, error };
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Cancellation Emails
// ═══════════════════════════════════════════════════════════════════════════════

interface BookingCancellationData {
    serviceName: string;
    date: string;       // YYYY-MM-DD
    startTime: string;  // display format e.g. "9:00 AM"
    customerName: string;
    customerEmail: string;
    bookingId: string;
    cancellationReason?: string;
    cancelledBy: 'customer' | 'merchant';
    siteName?: string;
    logoUrl?: string;
    overrides?: EmailOverrides;
}

/**
 * Notify the customer that their booking has been cancelled
 */
export async function sendBookingCancellationToCustomer(data: BookingCancellationData) {
    try {
        const dateFormatted = new Date(data.date + 'T12:00:00').toLocaleDateString('en-US', {
            weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
        });
        const refId = data.bookingId.slice(0, 8).toUpperCase();
        const initiator = data.cancelledBy === 'customer' ? 'You cancelled' : 'Your booking was cancelled';
        const reasonSection = data.cancellationReason
            ? `<div style="background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:14px;margin-top:16px;">
                <p style="margin:0;font-size:14px;color:#991b1b;"><strong>Reason:</strong> ${data.cancellationReason}</p>
               </div>`
            : '';

        const bcSubject = data.overrides?.subject || `Booking Cancelled — ${data.serviceName}`;
        const bcHeading = data.overrides?.heading || 'Booking Cancelled';
        const bcSubheading = data.overrides?.subheading || `${initiator} your appointment for ${data.serviceName}.`;

        await resend.emails.send({
            from: `${data.siteName || 'Keystone Web Design'} <bookings@keystoneweb.ca>`,
            to: data.customerEmail,
            subject: bcSubject,
            html: `
                <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:500px;margin:0 auto;">
                    ${buildEmailLogoHeader({ logoUrl: data.logoUrl, fallbackEmoji: '❌', fallbackBg: '#fee2e2', heading: bcHeading, subheading: bcSubheading })}
                    <div style="background:#f9fafb;border-radius:8px;padding:16px;">
                        <table style="width:100%;border-collapse:collapse;font-size:14px;">
                            <tr><td style="padding:6px 0;color:#6b7280;">Service</td><td style="padding:6px 0;text-align:right;font-weight:600;color:#111827;">${data.serviceName}</td></tr>
                            <tr><td style="padding:6px 0;color:#6b7280;">Date</td><td style="padding:6px 0;text-align:right;font-weight:600;color:#111827;">${dateFormatted}</td></tr>
                            <tr><td style="padding:6px 0;color:#6b7280;">Time</td><td style="padding:6px 0;text-align:right;font-weight:600;color:#111827;">${data.startTime}</td></tr>
                            <tr><td style="padding:6px 0;color:#6b7280;">Ref #</td><td style="padding:6px 0;text-align:right;font-weight:600;font-family:monospace;color:#111827;">${refId}</td></tr>
                        </table>
                    </div>
                    ${reasonSection}
                    ${buildEmailFooter(data.siteName, data.overrides?.footerText)}
                </div>
            `,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send booking cancellation email to customer:', error);
        return { success: false, error };
    }
}

/**
 * Notify the business owner that a booking was cancelled
 */
export async function sendBookingCancellationToOwner(data: BookingCancellationData, ownerEmail: string) {
    try {
        const dateFormatted = new Date(data.date + 'T12:00:00').toLocaleDateString('en-US', {
            weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
        });
        const refId = data.bookingId.slice(0, 8).toUpperCase();
        const initiatorLabel = data.cancelledBy === 'customer' ? 'Customer cancelled' : 'You cancelled';
        const reasonSection = data.cancellationReason
            ? `<p style="margin:8px 0 0;font-size:13px;color:#6b7280;"><strong>Reason:</strong> ${data.cancellationReason}</p>`
            : '';

        await resend.emails.send({
            from: 'Keystone Web Design <bookings@keystoneweb.ca>',
            to: ownerEmail,
            subject: `Booking Cancelled — ${data.serviceName} with ${data.customerName}`,
            html: `
                <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:500px;margin:0 auto;">
                    <div style="text-align:center;padding:24px 0;">
                        <div style="width:48px;height:48px;background:#fee2e2;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:24px;">❌</div>
                        <h1 style="margin:12px 0 4px;font-size:22px;color:#111827;">Booking Cancelled</h1>
                        <p style="margin:0;color:#6b7280;font-size:14px;">${initiatorLabel} — ${data.serviceName} with ${data.customerName}</p>
                    </div>
                    <div style="background:#f9fafb;border-radius:8px;padding:16px;margin-bottom:16px;">
                        <table style="width:100%;border-collapse:collapse;font-size:14px;">
                            <tr><td style="padding:6px 0;color:#6b7280;">Service</td><td style="padding:6px 0;text-align:right;font-weight:600;color:#111827;">${data.serviceName}</td></tr>
                            <tr><td style="padding:6px 0;color:#6b7280;">Date</td><td style="padding:6px 0;text-align:right;font-weight:600;color:#111827;">${dateFormatted}</td></tr>
                            <tr><td style="padding:6px 0;color:#6b7280;">Time</td><td style="padding:6px 0;text-align:right;font-weight:600;color:#111827;">${data.startTime}</td></tr>
                            <tr><td style="padding:6px 0;color:#6b7280;">Ref #</td><td style="padding:6px 0;text-align:right;font-weight:600;font-family:monospace;color:#111827;">${refId}</td></tr>
                        </table>
                    </div>
                    <div style="background:#f0f9ff;border-radius:8px;padding:16px;">
                        <h3 style="margin:0 0 8px;font-size:14px;color:#0c4a6e;">Customer Details</h3>
                        <p style="margin:2px 0;font-size:14px;color:#111827;"><strong>${data.customerName}</strong></p>
                        <p style="margin:2px 0;font-size:14px;color:#111827;">📧 ${data.customerEmail}</p>
                        ${reasonSection}
                    </div>
                    <p style="margin-top:24px;font-size:12px;color:#9ca3af;text-align:center;">Powered by Keystone Web Design</p>
                </div>
            `,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send booking cancellation email to owner:', error);
        return { success: false, error };
    }
}

interface OrderCancellationData {
    orderId: string;
    items: Array<{ name: string; price_cents: number; qty: number; variants?: Record<string, string> }>;
    subtotalCents: number;
    currency: string;
    customerName: string;
    customerEmail: string;
    cancellationReason?: string;
    siteName?: string;
    logoUrl?: string;
    overrides?: EmailOverrides;
}

/**
 * Notify the customer that their order has been cancelled (and refunded if applicable)
 */
export async function sendOrderCancellationToCustomer(data: OrderCancellationData & { refunded: boolean }) {
    try {
        const refId = `ORDER-${data.orderId.slice(0, 8).toUpperCase()}`;
        const total = `$${(data.subtotalCents / 100).toFixed(2)} ${data.currency}`;
        const itemsHtml = data.items.map(item => {
            const varStr = item.variants ? Object.values(item.variants).join(', ') : '';
            return `<tr>
                <td style="padding:6px 0;color:#111827;font-size:14px;">${item.name}${varStr ? ` <span style="color:#6b7280">(${varStr})</span>` : ''}</td>
                <td style="padding:6px 0;text-align:center;color:#6b7280;font-size:14px;">x${item.qty}</td>
                <td style="padding:6px 0;text-align:right;font-weight:600;color:#111827;font-size:14px;">$${(item.price_cents * item.qty / 100).toFixed(2)}</td>
            </tr>`;
        }).join('');

        const reasonSection = data.cancellationReason
            ? `<div style="background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:14px;margin-top:16px;">
                <p style="margin:0;font-size:14px;color:#991b1b;"><strong>Reason:</strong> ${data.cancellationReason}</p>
               </div>`
            : '';
        const refundSection = data.refunded
            ? `<div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:14px;margin-top:16px;">
                <p style="margin:0;color:#166534;font-size:14px;">💳 <strong>A refund of ${total} has been issued</strong> to your original payment method. It may take 5–10 business days to appear.</p>
               </div>`
            : '';

        const ocSubject = data.overrides?.subject || `Order Cancelled — ${refId}`;
        const ocHeading = data.overrides?.heading || 'Order Cancelled';
        const ocSubheading = data.overrides?.subheading || `Your order ${refId} has been cancelled.`;

        await resend.emails.send({
            from: `${data.siteName || 'Keystone Web Design'} <orders@keystoneweb.ca>`,
            to: data.customerEmail,
            subject: ocSubject,
            html: `
                <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:500px;margin:0 auto;">
                    ${buildEmailLogoHeader({ logoUrl: data.logoUrl, fallbackEmoji: '❌', fallbackBg: '#fee2e2', heading: ocHeading, subheading: ocSubheading })}
                    <div style="background:#f9fafb;border-radius:8px;padding:16px;">
                        <table style="width:100%;border-collapse:collapse;">${itemsHtml}
                            <tr><td colspan="2" style="padding:8px 0 4px;border-top:1px solid #e5e7eb;color:#6b7280;font-size:14px;">Total</td><td style="padding:8px 0 4px;border-top:1px solid #e5e7eb;text-align:right;font-weight:700;color:#111827;font-size:16px;">${total}</td></tr>
                        </table>
                    </div>
                    ${reasonSection}
                    ${refundSection}
                    <p style="margin-top:16px;font-size:12px;color:#9ca3af;text-align:center;">Ref: ${refId}</p>
                    ${buildEmailFooter(data.siteName, data.overrides?.footerText)}
                </div>`,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send order cancellation email to customer:', error);
        return { success: false, error };
    }
}

/**
 * Notify the business owner that they cancelled an order
 */
export async function sendOrderCancellationToOwner(data: OrderCancellationData & { refunded: boolean }, ownerEmail: string) {
    try {
        const refId = `ORDER-${data.orderId.slice(0, 8).toUpperCase()}`;
        const total = `$${(data.subtotalCents / 100).toFixed(2)} ${data.currency}`;
        const itemsSummary = data.items.map(i => `${i.qty}x ${i.name}`).join(', ');

        await resend.emails.send({
            from: 'Keystone Web Design <orders@keystoneweb.ca>',
            to: ownerEmail,
            subject: `Order Cancelled — ${refId} for ${data.customerName}`,
            html: `
                <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:500px;margin:0 auto;">
                    <div style="text-align:center;padding:24px 0;">
                        <div style="width:48px;height:48px;background:#fee2e2;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:24px;">❌</div>
                        <h1 style="margin:12px 0 4px;font-size:22px;color:#111827;">Order Cancelled</h1>
                        <p style="margin:0;color:#6b7280;font-size:14px;">${refId} — ${total}</p>
                    </div>
                    <div style="background:#f9fafb;border-radius:8px;padding:16px;margin-bottom:16px;">
                        <p style="margin:0;font-size:14px;color:#111827;"><strong>Items:</strong> ${itemsSummary}</p>
                        ${data.cancellationReason ? `<p style="margin:8px 0 0;font-size:14px;color:#111827;"><strong>Reason:</strong> ${data.cancellationReason}</p>` : ''}
                        ${data.refunded ? `<p style="margin:8px 0 0;font-size:14px;color:#166534;"><strong>Refund:</strong> ${total} refunded to customer's card</p>` : ''}
                    </div>
                    <div style="background:#f0f9ff;border-radius:8px;padding:16px;">
                        <h3 style="margin:0 0 8px;font-size:14px;color:#0c4a6e;">Customer</h3>
                        <p style="margin:2px 0;font-size:14px;color:#111827;"><strong>${data.customerName}</strong></p>
                        <p style="margin:2px 0;font-size:14px;color:#111827;">📧 ${data.customerEmail}</p>
                    </div>
                    <p style="margin-top:24px;font-size:12px;color:#9ca3af;text-align:center;">Powered by Keystone Web Design</p>
                </div>`,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send order cancellation email to owner:', error);
        return { success: false, error };
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Domain Emails
// ═══════════════════════════════════════════════════════════════════════════════

export async function sendDomainTransferCompleteEmail(data: {
    userEmail: string;
    domain: string;
    siteId: string;
    appUrl: string;
}) {
    try {
        const manageUrl = `${data.appUrl}/admin/domains?siteId=${data.siteId}`;
        const liveUrl = `https://${data.domain}`;

        await resend.emails.send({
            from: 'Keystone Web Design <noreply@keystoneweb.ca>',
            to: data.userEmail,
            subject: `Your domain transfer is complete — ${data.domain}`,
            html: `
                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 500px; margin: 0 auto; background: #ffffff;">
                    <!-- Header bar -->
                    <div style="background: #fe4545; height: 4px; border-radius: 4px 4px 0 0;"></div>

                    <!-- Body -->
                    <div style="padding: 40px 32px;">
                        <!-- Logo -->
                        <img style="width:200px; margin-bottom:32px;" src="https://www.keystoneweb.ca/assets/logo/keystone-logo.png" alt="Keystone Web" />

                        <!-- Heading -->
                        <h1 style="margin: 0 0 8px; font-size: 24px; font-weight: 700; color: #171717; letter-spacing: -0.02em;">Domain Transfer Complete</h1>
                        <p style="margin: 0 0 24px; font-size: 15px; color: #6b7280; line-height: 1.6;">
                            <strong style="color: #171717;">${data.domain}</strong> has been successfully transferred to Keystone Web. Your site is now live at your custom domain.
                        </p>

                        <!-- CTAs -->
                        <a href="${manageUrl}" style="display: inline-block; background: #fe4545; color: #ffffff; text-decoration: none; font-size: 15px; font-weight: 600; padding: 13px 28px; border-radius: 8px; letter-spacing: 0.01em; margin-bottom: 12px;">
                            Manage Domain →
                        </a>
                        <br />
                        <a href="${liveUrl}" style="display: inline-block; color: #fe4545; text-decoration: none; font-size: 14px; font-weight: 600; padding: 4px 0; margin-top: 4px;">
                            Visit ${data.domain} ↗
                        </a>

                        <!-- Divider -->
                        <div style="border-top: 1px solid #f3f4f6; margin: 32px 0;"></div>

                        <p style="margin: 0; font-size: 13px; color: #9ca3af; line-height: 1.6;">
                            Questions? Reply to this email or visit <a href="https://keystoneweb.ca" style="color: #6b7280;">keystoneweb.ca</a>.
                        </p>
                    </div>

                    <!-- Footer -->
                    <div style="padding: 16px 32px; background: #f9fafb; border-top: 1px solid #f3f4f6; border-radius: 0 0 4px 4px;">
                        <p style="margin: 0; font-size: 12px; color: #9ca3af; text-align: center;">
                            Powered by <strong style="color: #6b7280;">Keystone Web Design</strong>
                        </p>
                    </div>
                </div>
            `,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send domain transfer complete email:', error);
        return { success: false, error };
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Add-On Approval Email
// ═══════════════════════════════════════════════════════════════════════════════

export async function sendAddonApprovalEmail(data: {
    customerEmail: string;
    customerName?: string;
    addonLabel: string;
    quantity: number;
    monthlyPrice: number;
    settingsUrl: string;
}) {
    try {
        const quantityText = data.quantity > 1 ? `${data.quantity}× ` : '';
        await resend.emails.send({
            from: 'Keystone Web Design <noreply@keystoneweb.ca>',
            to: data.customerEmail,
            subject: `Add-On Approved — ${quantityText}${data.addonLabel}`,
            html: `
                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 500px; margin: 0 auto; background: #ffffff;">
                    <!-- Header bar -->
                    <div style="background: #fe4545; height: 4px; border-radius: 4px 4px 0 0;"></div>

                    <!-- Body -->
                    <div style="padding: 40px 32px;">
                        <!-- Logo wordmark -->
                        <img style="width:200px; margin-bottom:32px;" src="https://www.keystoneweb.ca/assets/logo/keystone-logo.png" alt="Keystone Web" />

                        <!-- Heading -->
                        <h1 style="margin: 0 0 8px; font-size: 24px; font-weight: 700; color: #171717; letter-spacing: -0.02em;">Add-On Approved!</h1>
                        <p style="margin: 0 0 28px; font-size: 15px; color: #6b7280; line-height: 1.6;">
                            ${data.customerName ? `Hi ${data.customerName},<br><br>` : ''}Your add-on request has been approved:
                        </p>

                        <!-- Add-on details -->
                        <div style="background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 12px; padding: 20px; margin: 0 0 28px;">
                            <p style="margin: 0 0 4px; font-size: 18px; font-weight: 700; color: #171717;">${quantityText}${data.addonLabel}</p>
                            <p style="margin: 0; font-size: 15px; color: #6b7280;">$${(data.monthlyPrice * data.quantity).toFixed(2)}/month</p>
                        </div>

                        <p style="margin: 0 0 28px; font-size: 15px; color: #6b7280; line-height: 1.6;">
                            To activate this add-on and update your billing, visit your account settings:
                        </p>

                        <!-- CTA Button -->
                        <a href="${data.settingsUrl}" style="display: inline-block; background: #fe4545; color: #ffffff; text-decoration: none; font-size: 15px; font-weight: 600; padding: 13px 28px; border-radius: 8px; letter-spacing: 0.01em;">
                            Activate Add-On →
                        </a>

                        <!-- Divider -->
                        <div style="border-top: 1px solid #f3f4f6; margin: 32px 0;"></div>

                        <!-- Footer note -->
                        <p style="margin: 0; font-size: 13px; color: #9ca3af; line-height: 1.6;">
                            This add-on will be charged as an additional line item on your existing Pro subscription. If you have any questions, reply to this email.
                        </p>
                    </div>
                </div>
            `,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send add-on approval email:', error);
        return { success: false, error };
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// MEMBERSHIP EMAILS
// ═══════════════════════════════════════════════════════════════════════════════

interface MemberEmailData {
    memberEmail: string;
    memberName?: string;
    siteName?: string;
    branding?: EmailBranding;
}

/**
 * Send email verification link to a new member.
 */
export async function sendMemberVerificationEmail(
    data: MemberEmailData & {
        verificationUrl: string;
        customSubject?: string;
        customBody?: string;
        ctaEnabled?: boolean;
        ctaLabel?: string;
    }
) {
    try {
        const greeting = data.memberName ? `Hi ${data.memberName},` : 'Hi there,';
        const defaultBody = `Thanks for signing up${data.siteName ? ` for ${data.siteName}` : ''}. Click the button below to verify your email address and activate your account.`;
        const showCta = data.ctaEnabled !== false;
        const bodyLines = [greeting, data.customBody || defaultBody];

        await resend.emails.send({
            from: `${data.siteName || 'Keystoneweb'} <noreply@keystoneweb.ca>`,
            to: data.memberEmail,
            subject: data.customSubject || `Verify your email${data.siteName ? ` for ${data.siteName}` : ''}`,
            html: buildMemberEmailHtml({
                heading: 'Verify Your Email',
                bodyLines,
                ctaLabel: showCta ? (data.ctaLabel || 'Verify Email') : undefined,
                ctaUrl: showCta ? data.verificationUrl : undefined,
                note: showCta
                    ? 'This link expires in 24 hours. If you didn\'t sign up, you can safely ignore this email.'
                    : `Verify your email by visiting this link (expires in 24 hours): ${data.verificationUrl}`,
                branding: data.branding,
            }),
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send member verification email:', error);
        return { success: false, error };
    }
}

/**
 * Send password reset link to a member.
 */
export async function sendMemberPasswordResetEmail(
    data: MemberEmailData & {
        resetUrl: string;
        customSubject?: string;
        customBody?: string;
        ctaEnabled?: boolean;
        ctaLabel?: string;
    }
) {
    try {
        const greeting = data.memberName ? `Hi ${data.memberName},` : 'Hi there,';
        const defaultBody = 'We received a request to reset your password. Click the button below to set a new one.';
        const showCta = data.ctaEnabled !== false;
        const bodyLines = [greeting, data.customBody || defaultBody];

        await resend.emails.send({
            from: `${data.siteName || 'Keystoneweb'} <noreply@keystoneweb.ca>`,
            to: data.memberEmail,
            subject: data.customSubject || `Reset your password${data.siteName ? ` for ${data.siteName}` : ''}`,
            html: buildMemberEmailHtml({
                heading: 'Reset Your Password',
                bodyLines,
                ctaLabel: showCta ? (data.ctaLabel || 'Reset Password') : undefined,
                ctaUrl: showCta ? data.resetUrl : undefined,
                note: showCta
                    ? 'This link expires in 1 hour. If you didn\'t request a password reset, you can safely ignore this email.'
                    : `Reset your password by visiting this link (expires in 1 hour): ${data.resetUrl}`,
                branding: data.branding,
            }),
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send member password reset email:', error);
        return { success: false, error };
    }
}

/**
 * Send welcome email to a verified member.
 */
export async function sendMemberWelcomeEmail(
    data: MemberEmailData & {
        customSubject?: string;
        customBody?: string;
        ctaEnabled?: boolean;
        ctaLabel?: string;
    }
) {
    try {
        const subject = data.customSubject || `Welcome to ${data.siteName || 'our community'}!`;
        const greeting = data.memberName ? `Hi ${data.memberName},` : 'Hi there,';
        const defaultBody = `Thanks for joining${data.siteName ? ` ${data.siteName}` : ''}! Your account is now active.`;
        const showCta = data.ctaEnabled === true;
        const bodyLines = [greeting, data.customBody || defaultBody];

        await resend.emails.send({
            from: `${data.siteName || 'Keystoneweb'} <noreply@keystoneweb.ca>`,
            to: data.memberEmail,
            subject,
            html: buildMemberEmailHtml({
                heading: subject,
                bodyLines,
                ctaLabel: showCta ? (data.ctaLabel || 'Get Started') : undefined,
                ctaUrl: showCta ? '#' : undefined,
                branding: data.branding,
            }),
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send member welcome email:', error);
        return { success: false, error };
    }
}

/**
 * Send new member signup notification to site owner.
 */
export async function sendMemberSignupNotification(
    data: { ownerEmail: string; memberEmail: string; memberName?: string; siteName?: string }
) {
    try {
        await resend.emails.send({
            from: `${data.siteName || 'Keystoneweb'} <noreply@keystoneweb.ca>`,
            to: data.ownerEmail,
            subject: `New member signup: ${data.memberName || data.memberEmail}`,
            html: buildMemberEmailHtml({
                heading: 'New Member Signup',
                bodyLines: [
                    `A new member has signed up for ${data.siteName || 'your site'}:`,
                    `<strong style="color:#0f172a;">${data.memberName || ''}</strong>${data.memberName ? '<br>' : ''}${data.memberEmail}`,
                ],
            }),
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send member signup notification:', error);
        return { success: false, error };
    }
}

/**
 * Send renewal confirmation email to a member whose subscription auto-renewed.
 */
export async function sendMemberRenewalEmail(
    data: MemberEmailData & {
        packageName: string;
        nextRenewalDate?: string;
        customSubject?: string;
        customBody?: string;
        ctaEnabled?: boolean;
        ctaLabel?: string;
    }
) {
    try {
        const subject = data.customSubject || `Your ${data.packageName} membership has been renewed`;
        const greeting = data.memberName ? `Hi ${data.memberName},` : 'Hi there,';
        const defaultBody = `Your ${data.packageName} membership${data.siteName ? ` with ${data.siteName}` : ''} has been successfully renewed. Thank you for your continued support!${data.nextRenewalDate ? `\n\nYour next renewal date is ${data.nextRenewalDate}.` : ''}`;
        const showCta = data.ctaEnabled === true;
        const bodyLines = [greeting, data.customBody || defaultBody];

        await resend.emails.send({
            from: `${data.siteName || 'Keystoneweb'} <noreply@keystoneweb.ca>`,
            to: data.memberEmail,
            subject,
            html: buildMemberEmailHtml({
                heading: 'Membership Renewed',
                bodyLines,
                ctaLabel: showCta ? (data.ctaLabel || 'View Membership') : undefined,
                ctaUrl: showCta ? '#' : undefined,
                branding: data.branding,
            }),
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send member renewal email:', error);
        return { success: false, error };
    }
}

/**
 * Send cancellation notification email to a member whose subscription was cancelled.
 */
/**
 * Send a 6-digit one-time sign-in code for passwordless checkout sign-in.
 * The code itself is rendered prominently in the body so customers can read
 * it from the email preview without opening.
 */
export async function sendMemberOtpEmail(
    data: MemberEmailData & { code: string },
) {
    try {
        const subject = `Your sign-in code: ${data.code}`;
        const greeting = data.memberName ? `Hi ${data.memberName},` : 'Hi there,';
        const bodyLines = [
            greeting,
            `Use this code to finish signing in${data.siteName ? ` to ${data.siteName}` : ''}:`,
            `<div style="font-size:32px;font-weight:700;letter-spacing:8px;text-align:center;margin:24px 0;padding:16px;background:#f8fafc;border-radius:8px;color:#0f172a;">${data.code}</div>`,
            'This code expires in 10 minutes.',
        ];

        await resend.emails.send({
            from: `${data.siteName || 'Keystoneweb'} <noreply@keystoneweb.ca>`,
            to: data.memberEmail,
            subject,
            html: buildMemberEmailHtml({
                heading: 'Your sign-in code',
                bodyLines,
                note: "If you didn't request this, you can safely ignore this email.",
                branding: data.branding,
            }),
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send member OTP email:', error);
        return { success: false, error };
    }
}

export async function sendMemberCancellationEmail(
    data: MemberEmailData & {
        packageName: string;
        accessEndDate?: string;
        customSubject?: string;
        customBody?: string;
        ctaEnabled?: boolean;
        ctaLabel?: string;
    }
) {
    try {
        const subject = data.customSubject || `Your ${data.packageName} membership has been cancelled`;
        const greeting = data.memberName ? `Hi ${data.memberName},` : 'Hi there,';
        const accessNote = data.accessEndDate
            ? ` You will retain access until ${data.accessEndDate}.`
            : '';
        const defaultBody = `Your ${data.packageName} membership${data.siteName ? ` with ${data.siteName}` : ''} has been cancelled.${accessNote}`;
        const showCta = data.ctaEnabled === true;
        const bodyLines = [greeting, data.customBody || defaultBody];

        await resend.emails.send({
            from: `${data.siteName || 'Keystoneweb'} <noreply@keystoneweb.ca>`,
            to: data.memberEmail,
            subject,
            html: buildMemberEmailHtml({
                heading: 'Membership Cancelled',
                bodyLines,
                ctaLabel: showCta ? (data.ctaLabel || 'Reactivate Membership') : undefined,
                ctaUrl: showCta ? '#' : undefined,
                branding: data.branding,
            }),
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send member cancellation email:', error);
        return { success: false, error };
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Transfer Reminder Email (cron: accepted but not yet published)
// ═══════════════════════════════════════════════════════════════════════════════

export async function sendTransferReminderEmail(data: {
    recipientEmail: string;
    siteName: string;
    domainName: string | null;
    hasPaidPlan: boolean;
    isPro: boolean;
    loginUrl: string;
}) {
    try {
        // Build status-specific guidance
        let guidanceHtml: string;
        if (!data.hasPaidPlan) {
            // No subscription — they need to pick a plan first
            guidanceHtml = `
                <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 16px; margin-top: 16px;">
                    <h3 style="margin: 0 0 8px; color: #92400e; font-size: 14px; font-weight: 700;">Choose a plan to publish</h3>
                    <p style="margin: 0; color: #92400e; font-size: 13px; line-height: 1.6;">
                        Your site is ready but needs an active plan before it can go live.
                        Log in and choose a plan to publish your site.
                        ${data.domainName
                            ? ` To keep <strong>${data.domainName}</strong> active on your site, select the <strong>Pro plan</strong>.`
                            : ''}
                    </p>
                </div>
            `;
        } else {
            // Has a plan — just hasn't clicked publish
            guidanceHtml = `
                <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 16px; margin-top: 16px;">
                    <h3 style="margin: 0 0 8px; color: #1e40af; font-size: 14px; font-weight: 700;">One click away</h3>
                    <p style="margin: 0; color: #1e40af; font-size: 13px; line-height: 1.6;">
                        Your plan is active — just log in and hit <strong>Publish</strong> to take your site live.
                        ${data.domainName && !data.isPro
                            ? ` To use <strong>${data.domainName}</strong> as your custom domain, upgrade to the <strong>Pro plan</strong> first.`
                            : ''}
                    </p>
                </div>
            `;
        }

        const domainRow = data.domainName
            ? `<tr><td style="padding: 6px 0; color: #6b7280;">Domain</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827; font-family: monospace;">${data.domainName}</td></tr>`
            : '';

        await resend.emails.send({
            from: 'Keystone Web Design <noreply@keystoneweb.ca>',
            to: data.recipientEmail,
            subject: `Reminder: Your site "${data.siteName}" is waiting to be published`,
            html: `
                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 520px; margin: 0 auto; background: #ffffff;">
                    <!-- Red top bar -->
                    <div style="background: #fe4545; height: 4px; border-radius: 4px 4px 0 0;"></div>

                    <!-- Body -->
                    <div style="padding: 40px 32px;">
                        <!-- Logo -->
                        <img style="width:180px; margin-bottom:32px;" src="https://www.keystoneweb.ca/assets/logo/keystone-logo.png" alt="Keystone Web" />

                        <!-- Heading -->
                        <h1 style="margin: 0 0 8px; font-size: 22px; font-weight: 700; color: #171717; letter-spacing: -0.02em;">
                            Your site is waiting to go live
                        </h1>
                        <p style="margin: 0 0 24px; font-size: 15px; color: #6b7280; line-height: 1.6;">
                            You accepted a site transfer a few days ago but haven't published yet.
                            Your site <strong style="color: #111827;">${data.siteName}</strong> is ready whenever you are.
                        </p>

                        <!-- Site details -->
                        <div style="background: #f9fafb; border-radius: 8px; padding: 16px; margin-bottom: 8px;">
                            <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
                                <tr><td style="padding: 6px 0; color: #6b7280;">Site</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #111827;">${data.siteName}</td></tr>
                                ${domainRow}
                                <tr><td style="padding: 6px 0; color: #6b7280;">Status</td><td style="padding: 6px 0; text-align: right; font-weight: 600; color: #f59e0b;">Unpublished</td></tr>
                            </table>
                        </div>

                        ${guidanceHtml}

                        <!-- CTA -->
                        <div style="margin-top: 28px; text-align: center;">
                            <a href="${data.loginUrl}" style="display: inline-block; background: #fe4545; color: #ffffff; text-decoration: none; font-size: 15px; font-weight: 600; padding: 14px 32px; border-radius: 8px; letter-spacing: 0.01em;">
                                Log In & Publish →
                            </a>
                        </div>

                        <div style="border-top: 1px solid #f3f4f6; margin: 28px 0 0;"></div>
                        <p style="margin: 16px 0 0; font-size: 12px; color: #9ca3af; line-height: 1.6;">
                            Questions? Reply to this email or visit <a href="https://keystoneweb.ca" style="color: #6b7280;">keystoneweb.ca</a>.
                        </p>
                    </div>

                    <!-- Footer -->
                    <div style="padding: 16px 32px; background: #f9fafb; border-top: 1px solid #f3f4f6; border-radius: 0 0 4px 4px;">
                        <p style="margin: 0; font-size: 12px; color: #9ca3af; text-align: center;">
                            Powered by <strong style="color: #6b7280;">Keystone Web Design</strong>
                        </p>
                    </div>
                </div>
            `,
        });
        return { success: true };
    } catch (error) {
        console.error('Failed to send transfer reminder email:', error);
        return { success: false, error };
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Content Moderation Alerts
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Send an internal ops alert when illegal/CSAEM content is detected.
 * CSAEM incidents also require a manual Cybertip.ca report if programmatic
 * reporting is not yet configured (CYBERTIP_API_URL not set).
 */
export async function sendModerationAlert(data: {
    eventId: string | null;
    severity: 'csaem' | 'adult' | 'review';
    contentType: 'image' | 'pdf' | 'text';
    detectionMethod: 'arachnid_hash' | 'vision_classifier' | 'text_classifier';
    siteId: string | null;
    userId: string | null;
    contentRef: string | null;
    cybertipReportId: string | null;
}) {
    let opsEmail = process.env.OPS_ALERT_EMAIL;
    if (!opsEmail) {
        const adminEmails = await getOpsAdminEmailList();
        opsEmail = adminEmails[0];
    }
    if (!opsEmail) {
        console.warn('[moderation] OPS_ALERT_EMAIL not configured and no admins found — skipping moderation alert email');
        return { success: false };
    }

    const severityLabel: Record<string, string> = {
        csaem: 'CSAEM (CHILD SAFETY — URGENT)',
        adult: 'Adult / Explicit Content',
        review: 'Flagged for Review',
    };

    const isCsaem = data.severity === 'csaem';
    const cybertipNote = isCsaem && !data.cybertipReportId
        ? `<p style="background:#fef2f2;border:1px solid #fca5a5;padding:12px;border-radius:6px;color:#991b1b;font-weight:600;">
             ACTION REQUIRED: CYBERTIP_API_URL is not configured. You must file a manual report at
             <a href="https://www.cybertip.ca" style="color:#dc2626;">cybertip.ca</a> for this incident.
           </p>`
        : isCsaem && data.cybertipReportId
            ? `<p style="background:#f0fdf4;border:1px solid #86efac;padding:12px;border-radius:6px;color:#166534;">
                 Cybertip.ca report submitted automatically. Report ID: <strong>${data.cybertipReportId}</strong>
               </p>`
            : '';

    try {
        await resend.emails.send({
            from: 'Keystone Web Design <noreply@keystoneweb.ca>',
            to: opsEmail,
            subject: `[MODERATION ALERT] ${severityLabel[data.severity]} — ${data.contentType}`,
            html: `
                <div style="font-family:monospace;max-width:600px;margin:0 auto;background:#fff;padding:24px;border:2px solid ${isCsaem ? '#dc2626' : '#f59e0b'};">
                    <h2 style="margin:0 0 16px;color:${isCsaem ? '#dc2626' : '#92400e'};">
                        Content Moderation Alert: ${severityLabel[data.severity]}
                    </h2>
                    ${cybertipNote}
                    <table style="width:100%;border-collapse:collapse;font-size:14px;">
                        <tr><td style="padding:6px 0;color:#6b7280;width:160px;">Event ID</td><td style="padding:6px 0;">${data.eventId ?? 'n/a'}</td></tr>
                        <tr><td style="padding:6px 0;color:#6b7280;">Severity</td><td style="padding:6px 0;font-weight:700;color:${isCsaem ? '#dc2626' : '#92400e'};">${data.severity.toUpperCase()}</td></tr>
                        <tr><td style="padding:6px 0;color:#6b7280;">Content Type</td><td style="padding:6px 0;">${data.contentType}</td></tr>
                        <tr><td style="padding:6px 0;color:#6b7280;">Detection Method</td><td style="padding:6px 0;">${data.detectionMethod}</td></tr>
                        <tr><td style="padding:6px 0;color:#6b7280;">Site ID</td><td style="padding:6px 0;">${data.siteId ?? 'n/a'}</td></tr>
                        <tr><td style="padding:6px 0;color:#6b7280;">User ID</td><td style="padding:6px 0;">${data.userId ?? 'n/a'}</td></tr>
                        <tr><td style="padding:6px 0;color:#6b7280;">Content Ref</td><td style="padding:6px 0;">${data.contentRef ?? 'n/a (blocked before storage)'}</td></tr>
                        <tr><td style="padding:6px 0;color:#6b7280;">Detected At</td><td style="padding:6px 0;">${new Date().toISOString()}</td></tr>
                    </table>
                    <p style="margin-top:20px;font-size:13px;color:#6b7280;">
                        Review in ops dashboard: <a href="https://ops.keystoneweb.ca/moderation">ops.keystoneweb.ca/moderation</a>
                    </p>
                    <p style="font-size:11px;color:#9ca3af;margin-top:8px;">
                        Do not delete flagged content — preservation is required under the Mandatory Reporting Act (S.C. 2011, c. 4).
                    </p>
                </div>
            `,
        });
        return { success: true };
    } catch (error) {
        console.error('[moderation] Failed to send moderation alert email:', error);
        return { success: false, error };
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Launch Service Onboarding
// ═══════════════════════════════════════════════════════════════════════════════

export async function sendLaunchOnboardingEmail(data: {
    recipientEmail: string;
    recipientName: string | null;
    businessName: string | null;
    onboardingUrl: string;
    isFollowUp?: boolean;
}) {
    try {
        const friendlyName = data.recipientName?.split(' ')[0] || 'there';
        const siteLabel = data.businessName || 'Your new site';

        const subject = data.isFollowUp
            ? `${siteLabel} — updates are ready to review`
            : `${siteLabel} is ready to launch 🎉`;

        const heading = data.isFollowUp
            ? `Updates are ready`
            : `${siteLabel} is ready`;

        const intro = data.isFollowUp
            ? `We've made the changes you requested. Take another look — when it looks right, you can launch.`
            : `We've built your site. Take a quick look, then launch when you're happy. The whole thing should only take a couple of minutes.`;

        await resend.emails.send({
            from: 'Keystone Web Design <noreply@keystoneweb.ca>',
            to: data.recipientEmail,
            subject,
            html: `
                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 520px; margin: 0 auto; background: #ffffff;">
                    <div style="background: #10b981; height: 4px; border-radius: 4px 4px 0 0;"></div>

                    <div style="padding: 40px 32px;">
                        <img style="width:180px; margin-bottom:32px;" src="https://www.keystoneweb.ca/assets/logo/keystone-logo.png" alt="Keystone Web" />

                        <h1 style="margin: 0 0 8px; font-size: 22px; font-weight: 700; color: #171717; letter-spacing: -0.02em;">
                            ${heading}
                        </h1>
                        <p style="margin: 0 0 24px; font-size: 15px; color: #6b7280; line-height: 1.6;">
                            Hi ${friendlyName}, ${intro}
                        </p>

                        <div style="background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 8px; padding: 16px; margin-bottom: 24px;">
                            <p style="margin: 0; font-size: 13px; color: #065f46; line-height: 1.6;">
                                <strong>What's next:</strong> Click the button below to set a password, preview your site, and launch. We'll handle the domain setup for you — you just review and approve.
                            </p>
                        </div>

                        <div style="text-align: center; margin: 28px 0;">
                            <a href="${data.onboardingUrl}" style="display: inline-block; background: #10b981; color: #ffffff; text-decoration: none; font-size: 15px; font-weight: 600; padding: 14px 32px; border-radius: 8px;">
                                ${data.isFollowUp ? 'Review updates →' : 'Set up & launch →'}
                            </a>
                        </div>

                        <div style="border-top: 1px solid #f3f4f6; margin: 28px 0 0;"></div>
                        <p style="margin: 16px 0 0; font-size: 12px; color: #9ca3af; line-height: 1.6;">
                            Questions? Just reply to this email and we'll help.
                        </p>
                    </div>
                </div>
            `,
        });

        return { success: true };
    } catch (error) {
        console.error('[launch-service] Failed to send onboarding email:', error);
        return { success: false, error };
    }
}

export async function sendDomainSetupInstructionsEmail(data: {
    recipientEmail: string;
    recipientName: string | null;
    businessName: string | null;
    domain: string;
    registrarName: string;
    registrarSignInUrl?: string;
    steps: string[];
    records: { type: string; name: string; value: string; description: string }[];
}) {
    try {
        const friendlyName = data.recipientName?.split(' ')[0] || 'there';
        const siteLabel = data.businessName || 'your new site';

        const recordsHtml = data.records
            .map(
                (rec, i) => `
                <tr>
                    <td style="padding: 10px 12px; background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 6px 6px 0 0; ${i > 0 ? 'border-top: none;' : ''}">
                        <div style="font-size: 11px; color: #6b7280; text-transform: uppercase; letter-spacing: 0.05em;">Record ${i + 1} — ${rec.type}</div>
                        <div style="margin-top: 4px; font-size: 12px; color: #6b7280;">${rec.description}</div>
                    </td>
                </tr>
                <tr>
                    <td style="padding: 10px 12px; background: #ffffff; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 6px 6px; margin-bottom: 10px;">
                        <div style="font-size: 12px; color: #6b7280; margin-bottom: 2px;"><strong>Name / Host:</strong> <code style="background: #f3f4f6; padding: 1px 5px; border-radius: 3px; font-family: ui-monospace, monospace; font-size: 12px;">${rec.name}</code></div>
                        <div style="font-size: 12px; color: #6b7280;"><strong>Value:</strong> <code style="background: #f3f4f6; padding: 1px 5px; border-radius: 3px; font-family: ui-monospace, monospace; font-size: 12px; word-break: break-all;">${rec.value}</code></div>
                    </td>
                </tr>
                <tr><td style="height: 8px;"></td></tr>
            `,
            )
            .join('');

        const stepsHtml = data.steps
            .map(
                (s, i) => `
                <li style="margin-bottom: 8px; color: #374151; font-size: 14px; line-height: 1.55;">
                    ${escapeHtml(s)}
                </li>
            `,
            )
            .join('');

        const registrarLink = data.registrarSignInUrl
            ? `<div style="margin-top: 6px;"><a href="${data.registrarSignInUrl}" style="color: #10b981; text-decoration: none; font-weight: 500; font-size: 13px;">Open ${escapeHtml(data.registrarName)} →</a></div>`
            : '';

        await resend.emails.send({
            from: 'Keystone Web Design <noreply@keystoneweb.ca>',
            to: data.recipientEmail,
            subject: `${siteLabel} is almost ready — set up your domain (${data.domain})`,
            html: `
                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 580px; margin: 0 auto; background: #ffffff;">
                    <div style="background: #10b981; height: 4px; border-radius: 4px 4px 0 0;"></div>

                    <div style="padding: 40px 32px;">
                        <img style="width:180px; margin-bottom:32px;" src="https://www.keystoneweb.ca/assets/logo/keystone-logo.png" alt="Keystone Web" />

                        <h1 style="margin: 0 0 8px; font-size: 22px; font-weight: 700; color: #171717; letter-spacing: -0.02em;">
                            One more step before launch
                        </h1>
                        <p style="margin: 0 0 20px; font-size: 15px; color: #6b7280; line-height: 1.6;">
                            Hi ${friendlyName}, ${siteLabel} is built and ready. To connect it to <strong style="color: #111827;">${data.domain}</strong>, we just need you to add three DNS records at your domain provider. It usually takes about 5 minutes.
                        </p>

                        <!-- Records -->
                        <h2 style="margin: 24px 0 12px; font-size: 15px; font-weight: 700; color: #111827;">The three records to add</h2>
                        <table style="width: 100%; border-collapse: separate; border-spacing: 0;">${recordsHtml}</table>

                        <!-- Registrar-specific steps -->
                        <h2 style="margin: 28px 0 12px; font-size: 15px; font-weight: 700; color: #111827;">How to add them at ${escapeHtml(data.registrarName)}</h2>
                        ${registrarLink}
                        <ol style="margin: 10px 0 0; padding-left: 22px;">${stepsHtml}</ol>

                        <!-- Reassurance -->
                        <div style="background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 8px; padding: 16px; margin-top: 24px;">
                            <p style="margin: 0; font-size: 13px; color: #065f46; line-height: 1.6;">
                                <strong>What happens next?</strong> Once your DNS is set, click the link in your launch email to finish. We&apos;ll automatically detect when DNS is ready and your site goes live the moment you complete checkout.
                            </p>
                        </div>

                        <div style="border-top: 1px solid #f3f4f6; margin: 28px 0 0;"></div>
                        <p style="margin: 16px 0 0; font-size: 12px; color: #9ca3af; line-height: 1.6;">
                            Stuck? Reply to this email and we&apos;ll help you get the records added.
                        </p>
                    </div>
                </div>
            `,
        });

        return { success: true };
    } catch (error) {
        console.error('[launch-service] Failed to send DNS setup email:', error);
        return { success: false, error };
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Google Business Profile Setup Guide Email
// ═══════════════════════════════════════════════════════════════════════════════

export async function sendGbpSetupGuideEmail(data: {
    recipientEmail: string;
    recipientName?: string;
    businessName: string;
    streetAddress: string;
    city: string;
    region: string;
    postalCode: string;
    country: string;
    phone: string;
    siteUrl: string;
    adminDashboardUrl: string;
}) {
    try {
        const esc = escapeHtml;
        const addressLine = [data.streetAddress, data.city, data.region, data.postalCode]
            .filter(Boolean).join(', ');

        await resend.emails.send({
            from: 'Keystone Web Design <noreply@keystoneweb.ca>',
            to: data.recipientEmail,
            subject: `Set up your Google Business Profile — ${data.businessName}`,
            html: `
                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; background: #ffffff;">
                    <!-- Header bar -->
                    <div style="background: #fe4545; height: 4px; border-radius: 4px 4px 0 0;"></div>

                    <div style="padding: 40px 32px;">
                        <!-- Logo -->
                        <img style="width:180px; margin-bottom:28px;" src="https://www.keystoneweb.ca/assets/logo/keystone-logo.png" alt="Keystone Web" />

                        <h1 style="margin: 0 0 8px; font-size: 22px; font-weight: 700; color: #171717; letter-spacing: -0.02em;">
                            Get your business on Google Maps
                        </h1>
                        <p style="margin: 0 0 24px; font-size: 15px; color: #6b7280; line-height: 1.6;">
                            Hi${data.recipientName ? ` ${esc(data.recipientName)}` : ''},
                            your website is looking great! The next step to getting found locally is creating a
                            <strong style="color: #111827;">Google Business Profile</strong> — it&rsquo;s free and puts your
                            business on Google Maps, in the Local Pack (the map results at the top of search), and in the
                            Knowledge Panel that appears when someone searches your name.
                        </p>

                        <!-- Business info card -->
                        <div style="background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 10px; padding: 20px; margin-bottom: 24px;">
                            <div style="font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #9ca3af; margin-bottom: 12px;">
                                Your Business Details
                            </div>
                            <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
                                <tr>
                                    <td style="padding: 6px 0; color: #6b7280; width: 100px;">Name</td>
                                    <td style="padding: 6px 0; color: #111827; font-weight: 600;">${esc(data.businessName)}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 6px 0; color: #6b7280;">Address</td>
                                    <td style="padding: 6px 0; color: #111827;">${esc(addressLine)}</td>
                                </tr>
                                ${data.phone ? `<tr>
                                    <td style="padding: 6px 0; color: #6b7280;">Phone</td>
                                    <td style="padding: 6px 0; color: #111827;">${esc(data.phone)}</td>
                                </tr>` : ''}
                                <tr>
                                    <td style="padding: 6px 0; color: #6b7280;">Website</td>
                                    <td style="padding: 6px 0; color: #111827;">${esc(data.siteUrl)}</td>
                                </tr>
                            </table>
                            <p style="margin: 12px 0 0; font-size: 12px; color: #9ca3af; line-height: 1.5;">
                                Use these exact details when filling out the Google form so your website and Google listing match perfectly.
                            </p>
                        </div>

                        <!-- CTA Button -->
                        <div style="text-align: center; margin: 28px 0;">
                            <a href="https://business.google.com/create" style="display: inline-block; background: #4285F4; color: #ffffff; text-decoration: none; font-size: 15px; font-weight: 600; padding: 14px 32px; border-radius: 8px; letter-spacing: 0.01em;">
                                Create Your Google Business Profile &rarr;
                            </a>
                        </div>

                        <!-- Steps -->
                        <div style="margin: 28px 0;">
                            <div style="font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #9ca3af; margin-bottom: 16px;">
                                Step-by-step guide
                            </div>

                            <table style="width: 100%; border-collapse: collapse;">
                                <tr>
                                    <td style="padding: 10px 12px 10px 0; vertical-align: top; width: 32px;">
                                        <div style="width: 28px; height: 28px; background: #4285F4; border-radius: 50%; color: #fff; font-size: 13px; font-weight: 700; text-align: center; line-height: 28px;">1</div>
                                    </td>
                                    <td style="padding: 10px 0; font-size: 14px; color: #374151; line-height: 1.5; border-bottom: 1px solid #f3f4f6;">
                                        <strong style="color: #111827;">Sign in to Google</strong><br>
                                        Click the blue button above and sign in with any Google account (Gmail). If you don&rsquo;t have one, you can create a free account in 2 minutes.
                                    </td>
                                </tr>
                                <tr>
                                    <td style="padding: 10px 12px 10px 0; vertical-align: top;">
                                        <div style="width: 28px; height: 28px; background: #4285F4; border-radius: 50%; color: #fff; font-size: 13px; font-weight: 700; text-align: center; line-height: 28px;">2</div>
                                    </td>
                                    <td style="padding: 10px 0; font-size: 14px; color: #374151; line-height: 1.5; border-bottom: 1px solid #f3f4f6;">
                                        <strong style="color: #111827;">Enter your business name</strong><br>
                                        Type <strong>&ldquo;${esc(data.businessName)}&rdquo;</strong> exactly as shown. If Google suggests an existing listing, select it and claim it instead.
                                    </td>
                                </tr>
                                <tr>
                                    <td style="padding: 10px 12px 10px 0; vertical-align: top;">
                                        <div style="width: 28px; height: 28px; background: #4285F4; border-radius: 50%; color: #fff; font-size: 13px; font-weight: 700; text-align: center; line-height: 28px;">3</div>
                                    </td>
                                    <td style="padding: 10px 0; font-size: 14px; color: #374151; line-height: 1.5; border-bottom: 1px solid #f3f4f6;">
                                        <strong style="color: #111827;">Choose a category</strong><br>
                                        Pick the one that best describes what you do (e.g. &ldquo;Plumber&rdquo;, &ldquo;Hair Salon&rdquo;, &ldquo;Restaurant&rdquo;). You can add more later.
                                    </td>
                                </tr>
                                <tr>
                                    <td style="padding: 10px 12px 10px 0; vertical-align: top;">
                                        <div style="width: 28px; height: 28px; background: #4285F4; border-radius: 50%; color: #fff; font-size: 13px; font-weight: 700; text-align: center; line-height: 28px;">4</div>
                                    </td>
                                    <td style="padding: 10px 0; font-size: 14px; color: #374151; line-height: 1.5; border-bottom: 1px solid #f3f4f6;">
                                        <strong style="color: #111827;">Add your address &amp; phone</strong><br>
                                        Copy the details from the card above so everything matches your website exactly. Consistency across the web is a major ranking factor.
                                    </td>
                                </tr>
                                <tr>
                                    <td style="padding: 10px 12px 10px 0; vertical-align: top;">
                                        <div style="width: 28px; height: 28px; background: #4285F4; border-radius: 50%; color: #fff; font-size: 13px; font-weight: 700; text-align: center; line-height: 28px;">5</div>
                                    </td>
                                    <td style="padding: 10px 0; font-size: 14px; color: #374151; line-height: 1.5; border-bottom: 1px solid #f3f4f6;">
                                        <strong style="color: #111827;">Set your website</strong><br>
                                        When asked for a website URL, enter: <strong>${esc(data.siteUrl)}</strong>
                                    </td>
                                </tr>
                                <tr>
                                    <td style="padding: 10px 12px 10px 0; vertical-align: top;">
                                        <div style="width: 28px; height: 28px; background: #4285F4; border-radius: 50%; color: #fff; font-size: 13px; font-weight: 700; text-align: center; line-height: 28px;">6</div>
                                    </td>
                                    <td style="padding: 10px 0; font-size: 14px; color: #374151; line-height: 1.5;">
                                        <strong style="color: #111827;">Verify your business</strong><br>
                                        Google needs to confirm you&rsquo;re the real owner. The most common method is a <strong>short video</strong> recorded on your phone — just walk through your business
                                        showing the address and signage. Other options include a phone call or postcard. This usually takes 1&ndash;5 business days.
                                    </td>
                                </tr>
                            </table>
                        </div>

                        <!-- After verification box -->
                        <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 10px; padding: 16px; margin: 24px 0;">
                            <h3 style="margin: 0 0 6px; color: #166534; font-size: 14px; font-weight: 700;">After you&rsquo;re verified</h3>
                            <p style="margin: 0; color: #166534; font-size: 13px; line-height: 1.6;">
                                Once Google approves your listing, let us know and we&rsquo;ll link it to your website automatically.
                                This enables real-time sync between your site and Google — keeping your local SEO in perfect shape.
                            </p>
                        </div>

                        <!-- Why it matters -->
                        <div style="border-top: 1px solid #f3f4f6; margin: 24px 0; padding-top: 20px;">
                            <div style="font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #9ca3af; margin-bottom: 12px;">
                                Why this matters
                            </div>
                            <table style="width: 100%; border-collapse: collapse;">
                                <tr>
                                    <td style="padding: 8px 16px 8px 0; vertical-align: top; font-size: 20px;">&#x1F4CD;</td>
                                    <td style="padding: 8px 0; font-size: 13px; color: #4b5563; line-height: 1.5;">
                                        <strong style="color: #111827;">Google Maps &amp; Local Pack</strong> — appear in the map results when locals search for what you do
                                    </td>
                                </tr>
                                <tr>
                                    <td style="padding: 8px 16px 8px 0; vertical-align: top; font-size: 20px;">&#x2B50;</td>
                                    <td style="padding: 8px 0; font-size: 13px; color: #4b5563; line-height: 1.5;">
                                        <strong style="color: #111827;">Reviews &amp; stars</strong> — collect Google reviews that show up right in search results
                                    </td>
                                </tr>
                                <tr>
                                    <td style="padding: 8px 16px 8px 0; vertical-align: top; font-size: 20px;">&#x1F50D;</td>
                                    <td style="padding: 8px 0; font-size: 13px; color: #4b5563; line-height: 1.5;">
                                        <strong style="color: #111827;">Knowledge Panel</strong> — a branded info box with your hours, phone, and photos when someone searches your name
                                    </td>
                                </tr>
                            </table>
                        </div>

                        <div style="border-top: 1px solid #f3f4f6; margin: 20px 0 0;"></div>
                        <p style="margin: 16px 0 0; font-size: 12px; color: #9ca3af; line-height: 1.6;">
                            Need help? Just reply to this email and our team will walk you through it.
                        </p>
                    </div>

                    <!-- Footer -->
                    <div style="padding: 16px 32px; background: #f9fafb; border-top: 1px solid #f3f4f6; border-radius: 0 0 4px 4px;">
                        <p style="margin: 0; font-size: 12px; color: #9ca3af; text-align: center;">
                            Powered by <strong style="color: #6b7280;">Keystone Web Design</strong>
                        </p>
                    </div>
                </div>
            `,
        });

        return { success: true };
    } catch (error) {
        console.error('Failed to send GBP setup guide email:', error);
        return { success: false, error };
    }
}

function escapeHtml(s: string): string {
    return s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}
