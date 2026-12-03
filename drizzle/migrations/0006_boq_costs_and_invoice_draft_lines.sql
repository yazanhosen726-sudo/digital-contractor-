ALTER TABLE public.boq_items
  ADD COLUMN IF NOT EXISTS material_unit_rate numeric(18,4) CHECK (material_unit_rate IS NULL OR material_unit_rate >= 0),
  ADD COLUMN IF NOT EXISTS labor_unit_rate numeric(18,4) CHECK (labor_unit_rate IS NULL OR labor_unit_rate >= 0);

ALTER TABLE public.receivables
  ADD COLUMN IF NOT EXISTS source_boq_id uuid REFERENCES public.boqs(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS receivables_source_boq_unique
  ON public.receivables(source_boq_id) WHERE source_boq_id IS NOT NULL;

CREATE TABLE public.receivable_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  receivable_id uuid NOT NULL REFERENCES public.receivables(id) ON DELETE CASCADE,
  boq_item_id uuid NOT NULL REFERENCES public.boq_items(id) ON DELETE RESTRICT,
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  description text NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 500),
  unit text CHECK (unit IS NULL OR unit = ANY (ARRAY['mm','cm','m','ft','in','mm2','cm2','m2','ft2','in2','mm3','cm3','m3','ft3','in3','ea'])),
  quantity numeric NOT NULL CHECK (quantity >= 0 AND quantity < 1000000000),
  material_unit_rate numeric(18,4) NOT NULL CHECK (material_unit_rate >= 0),
  labor_unit_rate numeric(18,4) NOT NULL CHECK (labor_unit_rate >= 0),
  line_total numeric(18,2) NOT NULL CHECK (line_total >= 0),
  created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX receivable_lines_receivable_idx ON public.receivable_lines(receivable_id, sort_order);
CREATE INDEX receivable_lines_org_idx ON public.receivable_lines(org_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.receivable_lines TO authenticated;
GRANT ALL ON public.receivable_lines TO service_role;
ALTER TABLE public.receivable_lines ENABLE ROW LEVEL SECURITY;

CREATE POLICY "org read receivable lines" ON public.receivable_lines FOR SELECT
  TO authenticated USING (public.is_org_member(org_id));
CREATE POLICY "org insert draft receivable lines" ON public.receivable_lines FOR INSERT
  TO authenticated WITH CHECK (
    public.can_write_org(org_id) AND created_by = auth.uid()
    AND EXISTS (SELECT 1 FROM public.receivables r WHERE r.id = receivable_id AND r.org_id = receivable_lines.org_id AND r.status = 'draft')
  );
CREATE POLICY "org update draft receivable lines" ON public.receivable_lines FOR UPDATE
  TO authenticated USING (
    public.can_write_org(org_id)
    AND EXISTS (SELECT 1 FROM public.receivables r WHERE r.id = receivable_id AND r.org_id = receivable_lines.org_id AND r.status = 'draft')
  ) WITH CHECK (
    public.can_write_org(org_id)
    AND EXISTS (SELECT 1 FROM public.receivables r WHERE r.id = receivable_id AND r.org_id = receivable_lines.org_id AND r.status = 'draft')
  );
CREATE POLICY "org delete draft receivable lines" ON public.receivable_lines FOR DELETE
  TO authenticated USING (
    public.can_write_org(org_id)
    AND EXISTS (SELECT 1 FROM public.receivables r WHERE r.id = receivable_id AND r.org_id = receivable_lines.org_id AND r.status = 'draft')
  );

CREATE OR REPLACE FUNCTION public.enforce_receivable_line_references()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE receivable_org uuid; boq_org uuid;
BEGIN
  SELECT org_id INTO receivable_org FROM public.receivables WHERE id = NEW.receivable_id;
  SELECT org_id INTO boq_org FROM public.boq_items WHERE id = NEW.boq_item_id;
  IF receivable_org IS NULL OR receivable_org <> NEW.org_id THEN RAISE EXCEPTION 'invoice must belong to the same business'; END IF;
  IF boq_org IS NULL OR boq_org <> NEW.org_id THEN RAISE EXCEPTION 'BOQ line must belong to the same business'; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.receivable_id <> OLD.receivable_id OR NEW.boq_item_id <> OLD.boq_item_id) THEN RAISE EXCEPTION 'invoice and BOQ source links cannot change'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.enforce_receivable_line_references() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER enforce_org_references BEFORE INSERT OR UPDATE ON public.receivable_lines
  FOR EACH ROW EXECUTE FUNCTION public.enforce_org_references();
CREATE TRIGGER enforce_receivable_line_references BEFORE INSERT OR UPDATE ON public.receivable_lines
  FOR EACH ROW EXECUTE FUNCTION public.enforce_receivable_line_references();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.receivable_lines
  FOR EACH ROW EXECUTE FUNCTION public.audit_row();