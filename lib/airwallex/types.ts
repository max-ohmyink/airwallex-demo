export interface LoginResponse {
  token: string;
  expires_at: string; // ISO datetime string
}

export interface PaymentIntentResponse {
  id: string;
  client_secret: string;
  amount: number;
  currency: string;
  status: PaymentIntentStatus;
  merchant_order_id: string;
}

export type PaymentIntentStatus =
  | "REQUIRES_PAYMENT_METHOD"
  | "REQUIRES_CUSTOMER_ACTION"
  | "REQUIRES_CAPTURE"
  | "PENDING"
  | "SUCCEEDED"
  | "FAILED"
  | "CANCELLED";

export interface CartItemInput {
  productId: string;
  quantity: number;
}
