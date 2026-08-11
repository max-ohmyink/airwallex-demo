export interface LoginResponse {
  token: string;
  expires_at: string;
}

export interface PaymentIntentResponse {
  id: string;
  client_secret: string;
  amount: number;
  currency: string;
  // Not a union on purpose: Airwallex adds statuses (CREATED, EXPIRED) that a
  // hand-written list silently gets wrong. Nothing here switches on it.
  status: string;
  /**
   * Present while the shopper still has to scan a QR or finish a redirect.
   * Shape varies per payment method, hence the index signature.
   */
  next_action?: {
    type?: string;
    url?: string;
    method?: string;
    [key: string]: unknown;
  };
}

export interface CartItemInput {
  productId: string;
  quantity: number;
}
