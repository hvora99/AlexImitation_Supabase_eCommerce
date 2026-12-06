import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';

export async function POST(req: Request) {
    try {
        const rawBody = await req.text();
        const signature = req.headers.get('x-razorpay-signature');

        if (!signature) {
            return NextResponse.json({ error: 'Missing signature' }, { status: 400 });
        }

        const expectedSignature = crypto.createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET!)
                                        .update(rawBody)
                                        .digest('hex');

        const sigBuffer = Buffer.from(signature);
        const expectedBuffer = Buffer.from(expectedSignature);

        if (sigBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(expectedBuffer, sigBuffer)) {
            return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
        }

        const payload = JSON.parse(rawBody);
        const eventId = req.headers.get('x-razorpay-event-id');
        if (!eventId) {
            return NextResponse.json({ error: 'Missing event ID' }, { status: 400 });
        }

        const eventType = payload.event;

        const supabaseAdmin = createSupabaseClient(
            process.env.NEXT_PUBLIC_SUPABASE_URL!,
            process.env.SUPABASE_SERVICE_ROLE_KEY!
        );

        const minimizedPayload = {
            id: payload.id,
            entity: payload.entity,
            event: payload.event,
            created_at: payload.created_at
        };

        // Call the claim_razorpay_webhook RPC
        const { data: claim, error: claimError } = await supabaseAdmin.rpc('claim_razorpay_webhook', {
            p_event_id: eventId,
            p_event_type: eventType,
            p_payload: minimizedPayload
        });

        if (claimError || !claim) {
            console.error('Webhook claim error:', claimError);
            return NextResponse.json({ error: 'Failed to claim event' }, { status: 500 });
        }

        if (claim.action === 'completed') {
            return NextResponse.json({ status: 'completed' });
        }

        if (claim.action === 'busy') {
            return NextResponse.json({ error: 'Concurrent processing' }, { status: 409 });
        }

        const token = claim.token;
        let finalStatus = 'failed';
        let errorMessage = '';

        try {
            if (eventType === 'payment.captured' || eventType === 'order.paid') {
                const paymentEntity = payload.payload.payment.entity;
                const rzpOrderId = paymentEntity.order_id;
                const rzpPaymentId = paymentEntity.id;

                // Fetch authoritative payment details
                const rzpReq = await fetch(`https://api.razorpay.com/v1/payments/${rzpPaymentId}`, {
                    headers: {
                        Authorization: `Basic ${Buffer.from(`${process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64')}`
                    }
                });

                if (!rzpReq.ok) {
                    throw new Error('Failed to verify payment with Razorpay');
                }

                const rzpPayment = await rzpReq.json();

                if (rzpPayment.status !== 'captured') {
                    if (rzpPayment.status === 'failed') {
                        finalStatus = 'ignored';
                        errorMessage = `Payment status is ${rzpPayment.status}`;
                    } else {
                        throw new Error(`Payment status is ${rzpPayment.status}`);
                    }
                } else {
                    let internalOrderId: string | null = null;
                    const { data: orderData } = await supabaseAdmin.from('orders').select('id').eq('razorpay_order_id', rzpOrderId).single();
                    internalOrderId = orderData?.id;

                    if (!internalOrderId) {
                        const rzpOrderReq = await fetch(`https://api.razorpay.com/v1/orders/${rzpOrderId}`, {
                            headers: {
                                Authorization: `Basic ${Buffer.from(`${process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64')}`
                            }
                        });

                        if (rzpOrderReq.ok) {
                            const rzpOrderData = await rzpOrderReq.json();
                            const receipt = rzpOrderData.receipt;
                            if (receipt) {
                                const { data: recOrder } = await supabaseAdmin.from('orders').select('id, amount_paise').eq('id', receipt).single();
                                if (recOrder && recOrder.amount_paise === rzpOrderData.amount) {
                                    await supabaseAdmin.rpc('bind_razorpay_order', {
                                        p_internal_order_id: recOrder.id,
                                        p_rzp_order_id: rzpOrderId,
                                        p_receipt: receipt,
                                        p_amount_paise: rzpOrderData.amount,
                                        p_currency: rzpOrderData.currency
                                    });
                                    internalOrderId = recOrder.id;
                                }
                            }
                        }
                    }

                    if (!internalOrderId) throw new Error('Order not found for given Razorpay Order ID.');

                    const { error: finalizeError } = await supabaseAdmin.rpc('finalize_payment', {
                        p_internal_order_id: internalOrderId,
                        p_rzp_order_id: rzpOrderId,
                        p_rzp_payment_id: rzpPaymentId,
                        p_amount_paise: rzpPayment.amount,
                        p_currency: rzpPayment.currency
                    });

                    if (finalizeError) throw new Error(finalizeError.message);
                    finalStatus = 'processed';
                }
            } else {
                finalStatus = 'ignored';
            }
        } catch (e: unknown) {
            finalStatus = 'failed';
            errorMessage = e instanceof Error ? e.message : 'Unknown error';
        }

        const { data: finishOk, error: finishError } = await supabaseAdmin.rpc('finish_razorpay_webhook', {
            p_event_id: eventId,
            p_token: token,
            p_status: finalStatus,
            p_error: errorMessage
        });

        if (finishError || !finishOk) {
            return NextResponse.json({ error: 'Failed to complete webhook processing' }, { status: 500 });
        }

        if (finalStatus === 'failed') {
            return NextResponse.json({ error: errorMessage }, { status: 500 });
        }

        return NextResponse.json({ status: finalStatus });
    } catch (err) {
        console.error('Webhook processing error:', err);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
