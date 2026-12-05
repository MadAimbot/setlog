// Öffentliche Konfiguration für die Handy-Web-App (enthält KEINEN PIN und KEINE geheimen Schlüssel!)
// Der Gruppen-PIN wird verschlüsselt in Supabase geprüft.
window.SETLOG_CLOUD = {
  enabled: true,
  supabaseUrl: "https://rzmmzsrabwoejaxmwvtl.supabase.co",
  supabaseAnonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJ6bW16c3JhYndvZWpheG13dnRsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY0ODk2MDksImV4cCI6MjExMjA2NTYwOX0.VGjus-aa3yVP4kKpcXBywdsv0suzQifg-VEQ7sgLDOw",
  bucket: "setlog",
  clipDurationSeconds: 5,
  windows: [
    { id: "midday",    label: "Mittags",      range: "12:00 – 15:00", start_hour: 12, end_hour: 15 },
    { id: "afternoon", label: "Nachmittags",  range: "16:00 – 19:00", start_hour: 16, end_hour: 19 },
    { id: "evening",   label: "Abends",       range: "20:00 – 23:00", start_hour: 20, end_hour: 23 }
  ],
  friends: [
    { name: "Xaver",   color: "#FF6B6B" },
    { name: "Ludwig",  color: "#4ECDC4" },
    { name: "Anton",   color: "#FFD166" },
    { name: "Vincent", color: "#A78BFA" },
    { name: "Felix",   color: "#38BDF8" },
    { name: "Jaron",   color: "#34D399" },
    { name: "Jonas",   color: "#FB923C" }
  ]
};
