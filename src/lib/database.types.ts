export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      accounts: {
        Row: {
          archived_at: string | null
          book_id: string
          counterparty_id: string | null
          created_at: string
          id: string
          kind: Database["public"]["Enums"]["account_kind"]
          name: string
          system_key: string | null
        }
        Insert: {
          archived_at?: string | null
          book_id: string
          counterparty_id?: string | null
          created_at?: string
          id?: string
          kind: Database["public"]["Enums"]["account_kind"]
          name: string
          system_key?: string | null
        }
        Update: {
          archived_at?: string | null
          book_id?: string
          counterparty_id?: string | null
          created_at?: string
          id?: string
          kind?: Database["public"]["Enums"]["account_kind"]
          name?: string
          system_key?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "accounts_book_id_fkey"
            columns: ["book_id"]
            isOneToOne: false
            referencedRelation: "books"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "accounts_counterparty_id_book_id_fkey"
            columns: ["counterparty_id", "book_id"]
            isOneToOne: false
            referencedRelation: "counterparties"
            referencedColumns: ["id", "book_id"]
          },
          {
            foreignKeyName: "accounts_counterparty_id_book_id_fkey"
            columns: ["counterparty_id", "book_id"]
            isOneToOne: false
            referencedRelation: "v_counterparty_balances"
            referencedColumns: ["counterparty_id", "book_id"]
          },
        ]
      }
      attachments: {
        Row: {
          byte_size: number | null
          entry_id: string
          id: string
          mime: string
          storage_path: string
          uploaded_at: string
        }
        Insert: {
          byte_size?: number | null
          entry_id: string
          id?: string
          mime: string
          storage_path: string
          uploaded_at?: string
        }
        Update: {
          byte_size?: number | null
          entry_id?: string
          id?: string
          mime?: string
          storage_path?: string
          uploaded_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "attachments_entry_id_fkey"
            columns: ["entry_id"]
            isOneToOne: false
            referencedRelation: "entries"
            referencedColumns: ["id"]
          },
        ]
      }
      books: {
        Row: {
          archived_at: string | null
          base_currency: string
          created_at: string
          fiscal_year_start_month: number
          id: string
          kind: Database["public"]["Enums"]["book_kind"]
          last_entry_number: number
          locked_through_date: string | null
          name: string
          owner_id: string
        }
        Insert: {
          archived_at?: string | null
          base_currency: string
          created_at?: string
          fiscal_year_start_month?: number
          id?: string
          kind: Database["public"]["Enums"]["book_kind"]
          last_entry_number?: number
          locked_through_date?: string | null
          name: string
          owner_id: string
        }
        Update: {
          archived_at?: string | null
          base_currency?: string
          created_at?: string
          fiscal_year_start_month?: number
          id?: string
          kind?: Database["public"]["Enums"]["book_kind"]
          last_entry_number?: number
          locked_through_date?: string | null
          name?: string
          owner_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "books_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      categories: {
        Row: {
          account_id: string
          account_kind: Database["public"]["Enums"]["account_kind"]
          archived_at: string | null
          book_id: string
          created_at: string
          direction: Database["public"]["Enums"]["category_direction"]
          id: string
          name: string
        }
        Insert: {
          account_id: string
          account_kind: Database["public"]["Enums"]["account_kind"]
          archived_at?: string | null
          book_id: string
          created_at?: string
          direction: Database["public"]["Enums"]["category_direction"]
          id?: string
          name: string
        }
        Update: {
          account_id?: string
          account_kind?: Database["public"]["Enums"]["account_kind"]
          archived_at?: string | null
          book_id?: string
          created_at?: string
          direction?: Database["public"]["Enums"]["category_direction"]
          id?: string
          name?: string
        }
        Relationships: [
          {
            foreignKeyName: "categories_account_id_account_kind_fkey"
            columns: ["account_id", "account_kind"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id", "kind"]
          },
          {
            foreignKeyName: "categories_account_id_account_kind_fkey"
            columns: ["account_id", "account_kind"]
            isOneToOne: false
            referencedRelation: "v_account_balances"
            referencedColumns: ["account_id", "kind"]
          },
          {
            foreignKeyName: "categories_account_id_book_id_fkey"
            columns: ["account_id", "book_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id", "book_id"]
          },
          {
            foreignKeyName: "categories_account_id_book_id_fkey"
            columns: ["account_id", "book_id"]
            isOneToOne: false
            referencedRelation: "v_account_balances"
            referencedColumns: ["account_id", "book_id"]
          },
          {
            foreignKeyName: "categories_book_id_fkey"
            columns: ["book_id"]
            isOneToOne: false
            referencedRelation: "books"
            referencedColumns: ["id"]
          },
        ]
      }
      counterparties: {
        Row: {
          archived_at: string | null
          book_id: string
          created_at: string
          id: string
          name: string
          note: string | null
          phone: string | null
        }
        Insert: {
          archived_at?: string | null
          book_id: string
          created_at?: string
          id?: string
          name: string
          note?: string | null
          phone?: string | null
        }
        Update: {
          archived_at?: string | null
          book_id?: string
          created_at?: string
          id?: string
          name?: string
          note?: string | null
          phone?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "counterparties_book_id_fkey"
            columns: ["book_id"]
            isOneToOne: false
            referencedRelation: "books"
            referencedColumns: ["id"]
          },
        ]
      }
      entries: {
        Row: {
          book_id: string
          counterparty_id: string | null
          created_at: string
          created_by: string
          created_xid: unknown
          description: string
          entry_date: string
          entry_number: number
          id: string
          kind: Database["public"]["Enums"]["entry_kind"]
          note: string | null
          replaces: string | null
          request_hash: string | null
          request_id: string | null
          reversed_by: string | null
          reverses: string | null
          source_doc_ref: string | null
        }
        Insert: {
          book_id: string
          counterparty_id?: string | null
          created_at?: string
          created_by: string
          created_xid?: unknown
          description: string
          entry_date: string
          entry_number?: number
          id?: string
          kind: Database["public"]["Enums"]["entry_kind"]
          note?: string | null
          replaces?: string | null
          request_hash?: string | null
          request_id?: string | null
          reversed_by?: string | null
          reverses?: string | null
          source_doc_ref?: string | null
        }
        Update: {
          book_id?: string
          counterparty_id?: string | null
          created_at?: string
          created_by?: string
          created_xid?: unknown
          description?: string
          entry_date?: string
          entry_number?: number
          id?: string
          kind?: Database["public"]["Enums"]["entry_kind"]
          note?: string | null
          replaces?: string | null
          request_hash?: string | null
          request_id?: string | null
          reversed_by?: string | null
          reverses?: string | null
          source_doc_ref?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "entries_book_id_fkey"
            columns: ["book_id"]
            isOneToOne: false
            referencedRelation: "books"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "entries_counterparty_id_book_id_fkey"
            columns: ["counterparty_id", "book_id"]
            isOneToOne: false
            referencedRelation: "counterparties"
            referencedColumns: ["id", "book_id"]
          },
          {
            foreignKeyName: "entries_counterparty_id_book_id_fkey"
            columns: ["counterparty_id", "book_id"]
            isOneToOne: false
            referencedRelation: "v_counterparty_balances"
            referencedColumns: ["counterparty_id", "book_id"]
          },
          {
            foreignKeyName: "entries_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "entries_replaces_fkey"
            columns: ["replaces", "book_id"]
            isOneToOne: false
            referencedRelation: "entries"
            referencedColumns: ["id", "book_id"]
          },
          {
            foreignKeyName: "entries_reversed_by_book_id_fkey"
            columns: ["reversed_by", "book_id"]
            isOneToOne: false
            referencedRelation: "entries"
            referencedColumns: ["id", "book_id"]
          },
          {
            foreignKeyName: "entries_reverses_book_id_fkey"
            columns: ["reverses", "book_id"]
            isOneToOne: false
            referencedRelation: "entries"
            referencedColumns: ["id", "book_id"]
          },
        ]
      }
      lent_items: {
        Row: {
          book_id: string
          counterparty_id: string
          created_at: string
          description: string | null
          due_on: string | null
          id: string
          lent_on: string
          name: string
          note: string | null
          returned_on: string | null
          status: Database["public"]["Enums"]["lent_item_status"]
        }
        Insert: {
          book_id: string
          counterparty_id: string
          created_at?: string
          description?: string | null
          due_on?: string | null
          id?: string
          lent_on: string
          name: string
          note?: string | null
          returned_on?: string | null
          status?: Database["public"]["Enums"]["lent_item_status"]
        }
        Update: {
          book_id?: string
          counterparty_id?: string
          created_at?: string
          description?: string | null
          due_on?: string | null
          id?: string
          lent_on?: string
          name?: string
          note?: string | null
          returned_on?: string | null
          status?: Database["public"]["Enums"]["lent_item_status"]
        }
        Relationships: [
          {
            foreignKeyName: "lent_items_book_id_fkey"
            columns: ["book_id"]
            isOneToOne: false
            referencedRelation: "books"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lent_items_counterparty_id_book_id_fkey"
            columns: ["counterparty_id", "book_id"]
            isOneToOne: false
            referencedRelation: "counterparties"
            referencedColumns: ["id", "book_id"]
          },
          {
            foreignKeyName: "lent_items_counterparty_id_book_id_fkey"
            columns: ["counterparty_id", "book_id"]
            isOneToOne: false
            referencedRelation: "v_counterparty_balances"
            referencedColumns: ["counterparty_id", "book_id"]
          },
        ]
      }
      postings: {
        Row: {
          account_id: string
          amount_minor: number
          book_id: string
          currency: string
          entry_id: string
          id: string
        }
        Insert: {
          account_id: string
          amount_minor: number
          book_id: string
          currency: string
          entry_id: string
          id?: string
        }
        Update: {
          account_id?: string
          amount_minor?: number
          book_id?: string
          currency?: string
          entry_id?: string
          id?: string
        }
        Relationships: [
          {
            foreignKeyName: "postings_account_id_book_id_fkey"
            columns: ["account_id", "book_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id", "book_id"]
          },
          {
            foreignKeyName: "postings_account_id_book_id_fkey"
            columns: ["account_id", "book_id"]
            isOneToOne: false
            referencedRelation: "v_account_balances"
            referencedColumns: ["account_id", "book_id"]
          },
          {
            foreignKeyName: "postings_entry_id_book_id_fkey"
            columns: ["entry_id", "book_id"]
            isOneToOne: false
            referencedRelation: "entries"
            referencedColumns: ["id", "book_id"]
          },
        ]
      }
      profiles: {
        Row: {
          base_currency: string
          created_at: string
          display_name: string
          id: string
        }
        Insert: {
          base_currency?: string
          created_at?: string
          display_name: string
          id: string
        }
        Update: {
          base_currency?: string
          created_at?: string
          display_name?: string
          id?: string
        }
        Relationships: []
      }
    }
    Views: {
      v_account_balances: {
        Row: {
          account_id: string | null
          account_name: string | null
          balance_minor: number | null
          book_id: string | null
          currency: string | null
          kind: Database["public"]["Enums"]["account_kind"] | null
        }
        Relationships: [
          {
            foreignKeyName: "accounts_book_id_fkey"
            columns: ["book_id"]
            isOneToOne: false
            referencedRelation: "books"
            referencedColumns: ["id"]
          },
        ]
      }
      v_cashbook_year_summary: {
        Row: {
          book_id: string | null
          currency: string | null
          expense_minor: number | null
          fiscal_year: number | null
          income_minor: number | null
          net_minor: number | null
          prior_period_expense_minor: number | null
          prior_period_income_minor: number | null
          prior_period_net_minor: number | null
        }
        Relationships: []
      }
      v_counterparty_balances: {
        Row: {
          balance_minor: number | null
          book_id: string | null
          counterparty_id: string | null
          currency: string | null
          name: string | null
        }
        Relationships: [
          {
            foreignKeyName: "counterparties_book_id_fkey"
            columns: ["book_id"]
            isOneToOne: false
            referencedRelation: "books"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      edit_entry: {
        Args: {
          p_entry_id: string
          p_replacement: Json
          p_request_id?: string
          p_today?: string
        }
        Returns: Json
      }
      purge_my_account: { Args: never; Returns: undefined }
      record_borrow: {
        Args: {
          p_account_id: string
          p_amount_minor: number
          p_book_id: string
          p_counterparty_id: string
          p_currency: string
          p_description: string
          p_entry_date: string
          p_note?: string
          p_request_id?: string
          p_source_doc_ref?: string
        }
        Returns: string
      }
      record_lend: {
        Args: {
          p_account_id: string
          p_amount_minor: number
          p_book_id: string
          p_counterparty_id: string
          p_currency: string
          p_description: string
          p_entry_date: string
          p_note?: string
          p_request_id?: string
          p_source_doc_ref?: string
        }
        Returns: string
      }
      record_money_in: {
        Args: {
          p_account_id: string
          p_amount_minor: number
          p_book_id: string
          p_category_id: string
          p_counterparty_id?: string
          p_currency: string
          p_description: string
          p_entry_date: string
          p_note?: string
          p_request_id?: string
          p_source_doc_ref?: string
        }
        Returns: string
      }
      record_money_out: {
        Args: {
          p_account_id: string
          p_amount_minor: number
          p_book_id: string
          p_category_id: string
          p_counterparty_id?: string
          p_currency: string
          p_description: string
          p_entry_date: string
          p_note?: string
          p_request_id?: string
          p_source_doc_ref?: string
        }
        Returns: string
      }
      record_opening_balance: {
        Args: {
          p_amount_minor: number
          p_book_id: string
          p_counterparty_id: string
          p_currency: string
          p_description: string
          p_direction: string
          p_entry_date: string
          p_note?: string
          p_request_id?: string
          p_source_doc_ref?: string
        }
        Returns: string
      }
      record_opening_balance_for_new_person: {
        Args: {
          p_amount_minor: number
          p_book_id: string
          p_currency: string
          p_description: string
          p_direction: string
          p_entry_date: string
          p_note?: string
          p_person_id: string
          p_person_name: string
          p_person_phone?: string
          p_request_id?: string
          p_source_doc_ref?: string
        }
        Returns: string
      }
      record_payment: {
        Args: {
          p_account_id: string
          p_amount_minor: number
          p_book_id: string
          p_counterparty_id: string
          p_currency: string
          p_direction: string
          p_entry_date: string
          p_note?: string
          p_request_id?: string
          p_source_doc_ref?: string
        }
        Returns: string
      }
      record_repayment: {
        Args: {
          p_account_id: string
          p_amount_minor: number
          p_book_id: string
          p_counterparty_id: string
          p_currency: string
          p_description: string
          p_direction: string
          p_entry_date: string
          p_note?: string
          p_request_id?: string
          p_source_doc_ref?: string
        }
        Returns: string
      }
      record_write_off: {
        Args: {
          p_amount_minor: number
          p_book_id: string
          p_counterparty_id: string
          p_currency: string
          p_description: string
          p_entry_date: string
          p_note?: string
          p_request_id?: string
          p_source_doc_ref?: string
        }
        Returns: string
      }
      reverse_entry: {
        Args: {
          p_description?: string
          p_entry_date?: string
          p_entry_id: string
          p_request_id?: string
          p_source_doc_ref?: string
          p_today?: string
        }
        Returns: string
      }
    }
    Enums: {
      account_kind: "asset" | "liability" | "income" | "expense" | "equity"
      book_kind: "personal" | "fie" | "company"
      category_direction: "income" | "expense"
      entry_kind:
        | "money_in"
        | "money_out"
        | "lend"
        | "borrow"
        | "repayment_in"
        | "repayment_out"
        | "transfer"
        | "adjustment"
      lent_item_status: "out" | "returned" | "lost"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {
      account_kind: ["asset", "liability", "income", "expense", "equity"],
      book_kind: ["personal", "fie", "company"],
      category_direction: ["income", "expense"],
      entry_kind: [
        "money_in",
        "money_out",
        "lend",
        "borrow",
        "repayment_in",
        "repayment_out",
        "transfer",
        "adjustment",
      ],
      lent_item_status: ["out", "returned", "lost"],
    },
  },
} as const

