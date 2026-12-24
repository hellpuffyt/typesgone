import { createClient } from "@supabase/supabase-js";

const supabase = createClient("https://example.supabase.co", "key");
const { data: photo } = await supabase.storage.from("photos").download("cat.png");
photo.sizee.toFixed(2);
