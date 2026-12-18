// Typed client for the B2B Clients endpoints (/clients). Admin-only server-side
// (crm:catalog.manage). A client is a role_id=8 user plus a `clients` profile row.
import { apiGet, apiPost, apiPatch } from "@/lib/api";

export interface ClientProfile {
  client_id: number;
  business_name: string | null;
  consultant_type: string | null;
  city: string | null;
  state: string | null;
  address: string | null;
  website: string | null;
  commission_model: string | null;
}

export interface ClientRow {
  id: number;
  name: string | null;
  username: string | null;
  email: string | null;
  phone: string | null;
  status: number | string | null; // 1 = active
  country: string | null;
  profile: ClientProfile | null;
}

export interface ClientListResponse {
  items: ClientRow[];
  total: number;
  page: number;
  limit: number;
}

export interface ClientListParams {
  page?: number;
  limit?: number;
  q?: string;
}

export interface ClientInput {
  name: string;
  username: string;
  phone?: string;
  email?: string;
  status?: number;
  business_name?: string;
  city?: string;
  state?: string;
  commission_model?: string;
  address?: string;
}

export type CreateClientInput = ClientInput & { password: string };
export type UpdateClientInput = Partial<ClientInput> & { password?: string };

export const listClients = (params: ClientListParams = {}) =>
  apiGet<ClientListResponse>("/clients", { ...params });

export const getClient = (id: number) => apiGet<ClientRow>(`/clients/${id}`);

export const createClient = (body: CreateClientInput) =>
  apiPost<ClientRow>("/clients", body);

export const updateClient = (id: number, body: UpdateClientInput) =>
  apiPatch<ClientRow>(`/clients/${id}`, body);

/** Name-only entry for pickers (GET /clients/options; any role that can view catalogs). */
export interface ClientOption {
  id: number;
  name: string | null;
}

export const listClientOptions = () => apiGet<ClientOption[]>("/clients/options");
