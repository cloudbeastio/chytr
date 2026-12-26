export type ApprovalTypeContract = {
  item_type: string;
  contract_version: number;
  on_approve_kind: string | null;
  required_fields: unknown;
  enforced_fields: unknown;
  minted_by: unknown;
  notes: string | null;
  active: boolean;
};

export type ApprovalEntityShape = {
  item_type: string;
  entity_table: string;
  contract_version: number;
  required_fields: unknown;
  allowed_fields: unknown;
  field_types: unknown;
  enum_values: unknown;
  defaults: unknown;
  fk_fields: unknown;
  notes: string | null;
  active: boolean;
  updated_at?: string;
};

export type ApprovalShapeSave = {
  item_type: string;
  entity_table: string;
  contract_version: number;
  required_fields?: unknown;
  allowed_fields?: unknown;
  enum_values?: unknown;
  fk_fields?: unknown;
  notes?: string | null;
  active?: boolean;
};
