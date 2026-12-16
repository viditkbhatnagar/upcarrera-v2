/**
 * application_magic_link.purpose values. Form links are 'initial' | 'resend' |
 * 'reopen' (MagicLinkService); a payment-receipt upload link is 'receipt'
 * (ReceiptLinkService). The two lanes never mix: the form session refuses a
 * receipt token and the receipt page refuses a form token.
 */
export const RECEIPT_LINK_PURPOSE = 'receipt';
