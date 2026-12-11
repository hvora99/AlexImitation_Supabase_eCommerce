'use server';

import { getCartVariants } from '@/app/cart/actions';
import {
  evaluateIdempotentReplayPaymentSafety,
  parseAcknowledgedReplayOrder,
  toPaise,
} from '@/lib/shipping';
import { createClient } from '@/utils/supabase/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import crypto from 'crypto';

interface CartItemInput {
  productId: string;
  variantId: string;
  quantity: number;
}

export async function placeOrderAction(
  formData: FormData,
  cartItems: CartItemInput[]
) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (process.env.CHECKOUT_ENABLED !== 'true') {
        const testUserEmail = process.env.TEST_USER_EMAIL;
        if (!testUserEmail || !user || user.email !== testUserEmail) {
            return { error: 'Checkout is currently disabled.' };
        }
    }

    if (!process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID?.startsWith('rzp_test_')) {
        return { error: 'Live payments are currently disabled.' };
    }
    if (authError || !user) {
      return { error: 'You must be logged in to checkout.' };
    }

    if (!cartItems || cartItems.length === 0) {
      return { error: 'Your cart is empty.' };
    }

    const checkoutAttemptId = formData.get('checkoutAttemptId') as string;
    if (!checkoutAttemptId) {
        return { error: 'Invalid checkout session.' };
    }

    const confirmedQuoteRaw = formData.get('confirmedQuote') as string | null;
    let confirmedQuote: {
      config_version: number;
      shipping_charge: number;
      subtotal_amount: number;
      total_amount: number;
      quote_hash: string;
    } | null = null;

    if (confirmedQuoteRaw) {
      try {
        const parsed = JSON.parse(confirmedQuoteRaw);
        if (
          parsed &&
          typeof parsed === 'object' &&
          typeof parsed.config_version === 'number' &&
          Number.isInteger(parsed.config_version) &&
          typeof parsed.shipping_charge === 'number' &&
          Number.isFinite(parsed.shipping_charge) &&
          typeof parsed.subtotal_amount === 'number' &&
          Number.isFinite(parsed.subtotal_amount) &&
          typeof parsed.total_amount === 'number' &&
          Number.isFinite(parsed.total_amount) &&
          typeof parsed.quote_hash === 'string' &&
          parsed.quote_hash.length > 0
        ) {
          confirmedQuote = parsed;
        }
      } catch {
        confirmedQuote = null;
      }
    }

    if (!confirmedQuote) {
      return {
        error: 'Shipping quotation must be reviewed before placing your order. Please refresh the order summary.',
        quoteChanged: true,
      };
    }

    const acknowledgedReplay = parseAcknowledgedReplayOrder(
      formData.get('acknowledgedReplayOrder') as string | null
    );

    const name = formData.get('name') as string;
    const phone = formData.get('phone') as string;
    const email = formData.get('email') as string;
    const line1 = formData.get('line1') as string;
    const line2 = formData.get('line2') as string;
    const city = formData.get('city') as string;
    const state = formData.get('state') as string;
    const postalCode = formData.get('postalCode') as string;
    const country = formData.get('country') as string;

    const fieldErrors: Record<string, string> = {};
    if (!name?.trim()) fieldErrors.name = 'Full name is required.';
    if (!phone?.trim()) fieldErrors.phone = 'Phone number is required.';
    if (!email?.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      fieldErrors.email = 'A valid email address is required.';
    }
    if (!line1?.trim()) fieldErrors.line1 = 'Address line 1 is required.';
    if (!city?.trim()) fieldErrors.city = 'City is required.';
    if (!postalCode?.trim()) fieldErrors.postalCode = 'Postal code is required.';
    if (!country?.trim()) fieldErrors.country = 'Country is required.';

    if (Object.keys(fieldErrors).length > 0) {
      return { fieldErrors };
    }

    const consolidatedItems = cartItems.reduce((acc, item) => {
      if (!acc[item.variantId]) acc[item.variantId] = { productId: item.productId, quantity: 0 };
      acc[item.variantId].quantity += item.quantity;
      return acc;
    }, {} as Record<string, { productId: string; quantity: number }>);

    const variantIds = Object.keys(consolidatedItems);
    const { data: dbVariants, error: dbError } = await getCartVariants(variantIds);

    if (dbError || !dbVariants) {
      return { error: 'Failed to retrieve product information.' };
    }

    const variantMap = dbVariants.reduce((acc, v) => {
      acc[v.variantId] = v;
      return acc;
    }, {} as Record<string, typeof dbVariants[0]>);

    const cartErrors: string[] = [];
    const rpcPayload: Array<{ product_id: string; variant_id: string; quantity: number }> = [];

    for (const [variantId, item] of Object.entries(consolidatedItems)) {
      const quantity = item.quantity;
      if (quantity <= 0) {
        cartErrors.push(`Invalid quantity for one of the items.`);
        continue;
      }
      const variant = variantMap[variantId];
      if (!variant || !variant.productActive || !variant.variantActive) {
        cartErrors.push(`An item in your cart is no longer available.`);
        continue;
      }
      if (typeof variant.price !== 'number' || variant.price < 0 || isNaN(variant.price)) {
        cartErrors.push(`${variant.productName} has an invalid price.`);
        continue;
      }
      if (quantity > variant.stockQuantity) {
        cartErrors.push(`Not enough stock for ${variant.productName}. Only ${variant.stockQuantity} available.`);
        continue;
      }
      rpcPayload.push({
        product_id: item.productId,
        variant_id: variantId,
        quantity: quantity
      });
    }

    if (cartErrors.length > 0) {
      return { cartErrors };
    }

    // Save or reuse address
    let addressId: string;
    const { data: existingOrders } = await supabase
        .from('orders')
        .select('shipping_address_id')
        .eq('profile_id', user.id)
        .eq('idempotency_key', checkoutAttemptId);

    if (existingOrders && existingOrders.length > 0) {
        addressId = existingOrders[0].shipping_address_id;
        const { data: existingAddr } = await supabase
            .from('addresses')
            .select('*')
            .eq('id', addressId)
            .single();

        if (existingAddr) {
             const submittedFirstName = name.split(' ')[0] || name;
             const submittedLastName = name.split(' ').slice(1).join(' ');

             if (existingAddr.first_name !== submittedFirstName ||
                 existingAddr.last_name !== submittedLastName ||
                 existingAddr.line1 !== line1 ||
                 (existingAddr.line2 || '') !== (line2 || '') ||
                 existingAddr.city !== city ||
                 (existingAddr.state || '') !== (state || '') ||
                 existingAddr.postal_code !== postalCode ||
                 existingAddr.country !== country) {
                 return { error: 'Checkout details changed. Please clear and try again.', clearAttempt: true };
             }
        }
    } else {
        const { data: addressData, error: addressError } = await supabase.from('addresses').insert({
            profile_id: user.id,
            first_name: name.split(' ')[0] || name,
            last_name: name.split(' ').slice(1).join(' '),
            line1,
            line2,
            city,
            state,
            postal_code: postalCode,
            country
        }).select('id').single();

        if (addressError || !addressData) {
            return { error: 'Failed to save address details.' };
        }
        addressId = addressData.id;
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceRoleKey) {
      return { error: 'Checkout configuration error. Please contact support.' };
    }

    const supabaseAdmin = createSupabaseClient(supabaseUrl, serviceRoleKey);

    const { data: rpcData, error: rpcError } = await supabaseAdmin.rpc('initiate_checkout_v2', {
      p_customer_id: user.id,
      p_idempotency_key: checkoutAttemptId,
      p_shipping_address_id: addressId,
      p_billing_address_id: addressId,
      p_items: rpcPayload,
      p_expected_quote: confirmedQuote,
    });

    if (rpcError) {
      console.error('Checkout RPC error:', rpcError.message);
      if (rpcError.message.includes('Checkout quote is stale')) {
        return {
          error: 'Shipping rates, product weights, or item prices changed before order creation. Please review the updated total and try again.',
          quoteChanged: true,
        };
      }
      if (
        rpcError.message.includes('missing valid weight') ||
        rpcError.message.includes('Shipping calculation unavailable')
      ) {
        return {
          error: rpcError.message,
          quoteChanged: true,
        };
      }
      if (rpcError.message.includes('unavailable')) {
        return {
          error: 'Some items in your cart are no longer available.',
          quoteChanged: true,
        };
      }
      if (rpcError.message.includes('Insufficient')) {
        return { error: 'Some items in your cart do not have enough stock available.' };
      }
      if (rpcError.message.includes('conflicting checkout details')) {
         return { error: 'Checkout session expired or details changed. Please try again.', clearAttempt: true };
      }
      return { error: 'Failed to place order due to a transaction issue.' };
    }

    const replaySafety = evaluateIdempotentReplayPaymentSafety({
      rpcData: (rpcData && typeof rpcData === 'object' ? rpcData : {}) as Record<string, unknown>,
      confirmedQuote,
      acknowledgedReplay,
    });

    if (!replaySafety.allowed) {
      return {
        error: replaySafety.error,
        replayConfirmationRequired: replaySafety.replayConfirmationRequired,
        ...(replaySafety.replayedOrder ? { replayedOrder: replaySafety.replayedOrder } : {}),
      };
    }

    const internalOrderId = rpcData.order_id;
    const expectedOrderPaise = toPaise(rpcData.total_amount);

    // Claim Razorpay order initialization
    const { data: claimData, error: claimError } = await supabaseAdmin.rpc('claim_razorpay_order_initialization', {
        p_internal_order_id: internalOrderId,
        p_customer_id: user.id,
        p_phone: phone
    });

    if (claimError || !claimData) {
        console.error('Initialization claim error:', claimError);
        return { error: 'Failed to initialize payment.' };
    }

    if (expectedOrderPaise === null || claimData.amount_paise !== expectedOrderPaise) {
        return { error: 'Payment amount mismatch with persisted order total. Please refresh checkout.' };
    }

    let rzpOrderId = claimData.razorpay_order_id;
    const amountPaise = claimData.amount_paise;
    const receipt = claimData.receipt;
    const currency = claimData.currency;

    if (claimData.action === 'ready') {
        // Ready to proceed
    } else if (claimData.action === 'recover') {
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 10000);

            const rzpOrdersReq = await fetch(`https://api.razorpay.com/v1/orders?receipt=${receipt}`, {
                headers: { Authorization: `Basic ${Buffer.from(`${process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64')}` },
                signal: controller.signal
            });
            clearTimeout(timeoutId);

            if (rzpOrdersReq.ok) {
                const rzpOrdersResponse = await rzpOrdersReq.json();
                interface RazorpayOrderResponse { receipt: string; amount: number; currency: string; id: string; }
                const matching = rzpOrdersResponse.items?.filter((o: RazorpayOrderResponse) => o.receipt === receipt && o.amount === amountPaise && o.currency === currency);
                if (matching && matching.length === 1) {
                    rzpOrderId = matching[0].id;
                    const { data: bindData, error: bindError } = await supabaseAdmin.rpc('bind_razorpay_order', {
                        p_internal_order_id: internalOrderId,
                        p_rzp_order_id: rzpOrderId,
                        p_receipt: receipt,
                        p_amount_paise: amountPaise,
                        p_currency: currency
                    });
                    if (bindError || !bindData || !bindData.payable) {
                        return { error: 'Payment initialization process failed.' };
                    }
                    rzpOrderId = bindData.razorpay_order_id;
                } else if (matching && matching.length > 1) {
                    await supabaseAdmin.rpc('mark_razorpay_initialization_unknown', { p_internal_order_id: internalOrderId });
                    return { error: 'Payment recovery requires reconciliation. Please contact support.' };
                } else {
                    await supabaseAdmin.rpc('mark_razorpay_initialization_unknown', { p_internal_order_id: internalOrderId });
                    return { error: 'Payment recovery failed. Please try again later.' };
                }
            } else {
                await supabaseAdmin.rpc('mark_razorpay_initialization_unknown', { p_internal_order_id: internalOrderId });
                return { error: 'Failed to contact payment gateway for recovery.' };
            }
        } catch (e: unknown) {
            console.error(e);
            await supabaseAdmin.rpc('mark_razorpay_initialization_unknown', { p_internal_order_id: internalOrderId });
            return { error: 'Network error during payment recovery.' };
        }
    } else if (claimData.action === 'create') {
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 10000);

            const rzpResponse = await fetch('https://api.razorpay.com/v1/orders', {
               method: 'POST',
               headers: {
                   'Content-Type': 'application/json',
                   Authorization: `Basic ${Buffer.from(`${process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64')}`
               },
               body: JSON.stringify({ amount: amountPaise, currency, receipt }),
               signal: controller.signal
            });
            clearTimeout(timeoutId);

            if (!rzpResponse.ok) {
                await supabaseAdmin.rpc('mark_razorpay_initialization_unknown', { p_internal_order_id: internalOrderId });
                return { error: 'Payment gateway rejected initialization.' };
            }
            const rzpOrder = await rzpResponse.json();
            rzpOrderId = rzpOrder.id;
            const { data: bindData, error: bindError } = await supabaseAdmin.rpc('bind_razorpay_order', {
                p_internal_order_id: internalOrderId,
                p_rzp_order_id: rzpOrderId,
                p_receipt: receipt,
                p_amount_paise: amountPaise,
                p_currency: currency
            });
            if (bindError || !bindData || !bindData.payable) {
                return { error: 'Failed to bind external order.' };
            }
            rzpOrderId = bindData.razorpay_order_id;
        } catch (e: unknown) {
            console.error(e);
            await supabaseAdmin.rpc('mark_razorpay_initialization_unknown', { p_internal_order_id: internalOrderId });
            return { error: 'Network error during payment gateway initialization.' };
        }
    }

    if (!rzpOrderId) {
        return { error: 'Payment initialization process failed.' };
    }

    return {
      success: true,
      orderId: internalOrderId,
      rzpOrderId: rzpOrderId,
      amountPaise,
      customerDetails: {
          name, email, phone
      }
    };
  } catch (err) {
    console.error('Checkout validation error:', err);
    return { error: 'An unexpected error occurred during checkout.' };
  }
}

export async function verifyPaymentAction(
    internalOrderId: string,
    rzpPaymentId: string,
    rzpOrderId: string,
    rzpSignature: string
) {
    try {
        const supabase = await createClient();
        const { data: { user }, error: authError } = await supabase.auth.getUser();
        if (authError || !user) {
            return { error: 'You must be logged in to verify payment.' };
        }

        const { data: orderData } = await supabase.from('orders').select('id, razorpay_order_id').eq('id', internalOrderId).eq('profile_id', user.id).single();
        if (!orderData) {
            return { error: 'Order not found or unauthorized.' };
        }

        const storedRzpOrderId = orderData.razorpay_order_id;

        const expectedSignature = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET!)
                                        .update(`${storedRzpOrderId}|${rzpPaymentId}`)
                                        .digest('hex');

        const sigBuffer = Buffer.from(rzpSignature, 'hex');
        const expectedBuffer = Buffer.from(expectedSignature, 'hex');

        if (sigBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(expectedBuffer, sigBuffer)) {
            return { error: 'Payment signature verification failed.' };
        }

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10000);
        const rzpResponse = await fetch(`https://api.razorpay.com/v1/payments/${rzpPaymentId}`, {
            headers: {
                Authorization: `Basic ${Buffer.from(`${process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64')}`
            },
            signal: controller.signal
        });
        clearTimeout(timeoutId);

        if (!rzpResponse.ok) {
            return { error: 'Failed to verify payment with Razorpay. Status is pending.' };
        }

        const rzpPayment = await rzpResponse.json();

        if (rzpPayment.status !== 'captured') {
            return { error: `Payment is not successfully captured yet. Current status: ${rzpPayment.status}` };
        }

        if (rzpPayment.order_id !== storedRzpOrderId) {
            return { error: 'Provider order association mismatch.' };
        }

        const supabaseAdmin = createSupabaseClient(
            process.env.NEXT_PUBLIC_SUPABASE_URL!,
            process.env.SUPABASE_SERVICE_ROLE_KEY!
        );

        const { data: finalizeData, error: finalizeError } = await supabaseAdmin.rpc('finalize_payment', {
            p_internal_order_id: internalOrderId,
            p_rzp_order_id: storedRzpOrderId,
            p_rzp_payment_id: rzpPaymentId,
            p_amount_paise: rzpPayment.amount,
            p_currency: rzpPayment.currency
        });

        if (finalizeError) {
            console.error('Finalize payment error:', finalizeError);
            return { error: 'Failed to finalize order. Our team will look into this.' };
        }

        const { data: orderItems } = await supabaseAdmin.from('order_items').select('variant_id, quantity').eq('order_id', internalOrderId);

        return {
            success: true,
            fulfilled: finalizeData.fulfilled,
            reconciliationRequired: finalizeData.reconciliation_required,
            replayed: finalizeData.replayed,
            purchasedItems: orderItems
        };
    } catch (err) {
        console.error('Payment verification error:', err);
        return { error: 'An unexpected error occurred during payment verification.' };
    }
}
