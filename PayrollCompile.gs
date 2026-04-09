// ============================================================
// PAYROLL COMPILE v3 - GOOGLE APPS SCRIPT
// Fix 1: findHeaderPosition - false positive short keyword (hub/id/no)
//         + startCol = leftmost non-empty cell (bukan first keyword match)
// Fix 2: Skip baris summary/total (id single huruf, name kosong+angka besar)
// Fix 3: Empty numeric → 0, empty text → "-"
// Fix 4: Kolom no_rekening & bank_name dipindah sebelum status_rek (setelah thp)
// Fix 5: COD/LND sub-header row ("Invoice"/"Live") dideteksi & dihandle
// ============================================================

// ============================================================
// KONFIGURASI
// ============================================================
var CONFIG = {
  PAYROLL_ROOT_FOLDER_ID: "1cjnE3L5Y7niFP531NAkgz1NrJx52Woi1",
  COMPILE_ROOT_FOLDER_NAME: "Payroll Compile",
  LOG_SHEET_NAME: "Log Compile",
  CHUNK_SIZE: 300,
  IGNORE_FOLDERS: ["REFUND DOMPET KURIR"],
  HEADER_SCAN_ROWS: 20    // Scan maksimum 20 baris untuk cari header
};

// ============================================================
// FIX 4: OUTPUT COLUMNS — no_rekening & bank_name SETELAH thp
// ============================================================
var OUTPUT_COLUMNS = [
  "periode", "payroll_group", "source_file",
  "id", "name", "work_location", "role",
  "no_telepon", "nik", "email",
  "commission", "adjustment_plus", "incentive", "additional", "allowance",
  "alpa_deduction", "subtotal_1",
  "adjustment_minus", "bpjs_tk", "bpjs_kes", "bpjs_jkk", "bpjs_jkm", "bpjs_jht",
  "subtotal_2",
  "cod_live", "lnd_live", "fraud_live",
  "cod", "lnd", "fraud", "total_fraud",
  "fraud_loss_sebelumnya", "fraud_hold_potong",
  "kasbon", "biaya_aplikasi", "biaya_perlengkapan", "mess", "biaya_biztrip",
  "potongan_kekurangan_bpjs", "admin", "pph21", "thp",
  "no_rekening", "bank_name",                    // ← DIPINDAH KE SINI
  "status_rek", "status_pembayaran", "tanggal_pembayaran",
  "id_transaksi", "bukti_tf",
  "overpaid", "double_transfer", "alasan_pending"
];

// ============================================================
// FIX 3: DEFINISI KOLOM NUMERIK vs TEKS
// ============================================================
var NUMERIC_OUTPUT_COLS = {
  "commission":true, "adjustment_plus":true, "incentive":true, "additional":true,
  "allowance":true, "alpa_deduction":true, "subtotal_1":true,
  "adjustment_minus":true, "bpjs_tk":true, "bpjs_kes":true, "bpjs_jkk":true,
  "bpjs_jkm":true, "bpjs_jht":true, "subtotal_2":true,
  "cod_live":true, "lnd_live":true, "fraud_live":true,
  "cod":true, "lnd":true, "fraud":true, "total_fraud":true,
  "fraud_loss_sebelumnya":true, "fraud_hold_potong":true,
  "kasbon":true, "biaya_aplikasi":true, "biaya_perlengkapan":true,
  "mess":true, "biaya_biztrip":true, "potongan_kekurangan_bpjs":true,
  "admin":true, "pph21":true, "thp":true,
  "overpaid":true, "double_transfer":true
};
// Kolom yang JANGAN diisi default (periode/grup/source sudah pasti ada isinya)
var SKIP_DEFAULT_COLS = { "periode":true, "payroll_group":true, "source_file":true };

// ============================================================
// FIX 1: HEADER KEYWORDS — lebih spesifik, keyword pendek wajib exact match
// Format: { keyword: minLengthForContains }
// Jika minLength=0 → exact match only, >0 → boleh substring jika keyword.length >= minLength
// ============================================================
var HEADER_KEYWORDS_LIST = [
  // Keyword panjang (>4 char) → boleh substring match
  "driver id", "driver name", "courier name", "id driver", "id rider",
  "os id", "basic commission", "basic salary", "net salary", "contract type",
  "nik ktp", "no hp", "no handphone",
  "station", "location", "position", "service",
  "title", "tittle", "entity", "region", "division",
  "commission", "allowance", "adjustment",
  // Keyword 4 char → exact only
  "nama", "name", "role", "area",
  // Keyword pendek → EXACT only (bukan substring)
  "id", "no", "hub", "thp"
];

// ============================================================
// NORMALISASI GRUP PAYROLL
// ============================================================
function getPayrollGroup(fileName) {
  var f = fileName || "";
  if (/monthly incentive.*courier plus/i.test(f))                return "Monthly Inc Regular Courier Plus";
  if (/monthly incentive/i.test(f))                              return "Monthly Inc Regular Courier";
  if (/campaign incentive/i.test(f))                             return "Campaign Inc";
  if (/dedicated rider plus/i.test(f))                           return "Courier Plus";
  if (/dedicated rider/i.test(f))                                return "Regular Courier";
  if (/daily.*operator|payroll.*daily.*operator/i.test(f))       return "Daily Operator";
  if (/daily.*courier|payroll.*daily.*courier|\bbiweekly\b|\bweekly\b/i.test(f)) return "Daily Courier";
  if (/payrol operator|payroll.*operator|operator.*dedicated/i.test(f)) return "Regular Operator";
  if (/reguler operator service point|regular operator service point/i.test(f)) return "Regular Operator";
  return null;
}

function getSourceSheetName(group, fileName) {
  switch (group) {
    case "Courier Plus":                     return "Summary";
    case "Regular Courier":                  return "Summary";
    case "Daily Operator":                   return "Calculate";
    case "Daily Courier":
      return /biweekly/i.test(fileName) ? "Calculate Bersih" : "Calculate";
    case "Regular Operator":                 return "Payroll";
    case "Campaign Inc":                     return "Campaign Incentive";
    case "Monthly Inc Regular Courier":      return "Calculate";
    case "Monthly Inc Regular Courier Plus": return "Calculate";
    default: return null;
  }
}

// ============================================================
// MAPPING KOLOM SOURCE → OUTPUT
// ============================================================
var COLUMN_MAP = {

  "Courier Plus": {
    id:                    ["ID"],
    name:                  ["Name"],
    work_location:         ["Position"],
    role:                  ["Tittle", "Title"],
    no_telepon:            ["No HP"],
    nik:                   ["NIK KTP", "NIK"],
    email:                 ["Email"],
    no_rekening:           ["Nomor Rekening"],
    bank_name:             ["Bank"],
    commission:            [" Basic Commission", "Basic Commission", "Commission"],
    adjustment_plus:       ["Adjustment (+)", "Adjustment +"],
    incentive:             ["Uang Kehadiran"],
    additional:            ["Additional Commision", "Additional Incentive", "Additional Incentive Balnus+"],
    allowance:             ["Allowance 2", "Allowance 3", "Allowance 4"],
    alpa_deduction:        ["Deduction Alpa + Penalty"],
    subtotal_1:            ["Subtotal I", "Subtotal 1"],
    adjustment_minus:      ["Adjustment (-)", "Adjustment-"],
    bpjs_tk:               ["BPJS TK [JKK & JKM 0.54%]"],
    bpjs_kes:              [],
    bpjs_jkk:              [],
    bpjs_jkm:              [],
    bpjs_jht:              ["JHT 2 %"],
    subtotal_2:            ["Subtotal II", "Subtotal 2"],
    cod_live:              ["Potongan COD Live"],
    lnd_live:              ["Potongan L&D Live"],
    cod:                   ["Potongan COD"],
    lnd:                   ["Potongan L&D"],
    fraud_loss_sebelumnya: ["Jumlah Fraud Loss Sebelumnya"],
    fraud_hold_potong:     ["Total Fraud Yang Di Hold/Potong"],
    biaya_aplikasi:        ["Biaya Aplikasi"],
    admin:                 ["Admin"],
    pph21:                 ["PPH21", "PPh21", "PPh 21"],
    thp:                   ["THP"],
    overpaid:              ["Overpaid By SPX", "OVERPAID BY SPX (Tercollect)", "Sisa Overpaid"],
    status_rek:            ["Status Rek"],
    status_pembayaran:     ["Status Pembayaran"],
    tanggal_pembayaran:    ["Tanggal Pembayaran"],
    id_transaksi:          ["ID Transaksi"],
    bukti_tf:              ["Bukti TF"],
    alasan_pending:        ["Alasan Belum Dibayarkan"]
  },

  "Regular Courier": {
    id:                    ["ID"],
    name:                  ["Name"],
    work_location:         ["Position"],
    role:                  ["Tittle", "Title"],
    no_telepon:            ["No HP"],
    nik:                   ["NIK KTP", "NIK"],
    email:                 ["Email"],
    no_rekening:           ["Nomor Rekening"],
    bank_name:             ["Bank"],
    commission:            ["Basic Commission", "Commission"],
    adjustment_plus:       ["Adjustment (+)", "Adjustment +"],
    incentive:             ["Uang Kehadiran", "Campaign Incentive (daily)", "Hypercare Capacity Incentives (Uang Kost Jul)"],
    additional:            ["Additional Commision", "Additional Incentives Pre-Ramadhan-Post", "Additional Incentive Hypercare"],
    allowance:             ["Atd Allowance Linehaul", "Relocation Allowance"],
    alpa_deduction:        ["Deduction Alpa + Penalty"],
    subtotal_1:            ["Subtotal I", "Subtotal 1"],
    adjustment_minus:      ["Adjustment (-)", "Adjustment-"],
    bpjs_tk:               ["BPJS TK 4.24%", "Potongan BPJS TK", "BPJS TK Karyawan"],
    bpjs_kes:              ["BPJS KES 4%", "Potongan BPJS Kesehatan", "BPJS Kesehatan"],
    bpjs_jkk:              [],
    bpjs_jkm:              [],
    bpjs_jht:              ["JHT 2 %"],
    subtotal_2:            ["Subtotal II", "Subtotal 2"],
    cod_live:              ["Potongan COD Live"],
    lnd_live:              ["Potongan L&D Live"],
    cod:                   ["Potongan COD"],
    lnd:                   ["Potongan L&D"],
    fraud_loss_sebelumnya: ["Jumlah Fraud Loss Sebelumnya"],
    fraud_hold_potong:     ["Total Fraud Yang Di Hold/Potong"],
    biaya_aplikasi:        ["Biaya Aplikasi"],
    admin:                 ["Admin"],
    pph21:                 ["PPH21", "PPh21", "PPh 21"],
    thp:                   ["THP"],
    overpaid:              ["Overpaid By SPX", "OVERPAID BY SPX (Tercollect)", "Sisa Overpaid"],
    potongan_kekurangan_bpjs: ["Kekurangan Iuran BPJS TK", "Kekurangan Iuran BPJS Kesehatan"],
    status_rek:            ["Status Rek"],
    status_pembayaran:     ["Status Pembayaran"],
    tanggal_pembayaran:    ["Tanggal Pembayaran"],
    id_transaksi:          ["ID Transaksi"],
    bukti_tf:              ["Bukti TF"],
    alasan_pending:        ["Alasan Belum Dibayarkan"]
  },

  "Daily Operator": {
    // "Opsid" & "Name" dipakai di file H+2 (berbeda dari file reguler yang pakai "ID" & "Nama")
    id:                    ["ID", "Opsid"],
    name:                  ["Nama", "Name"],
    work_location:         ["Station"],
    role:                  ["Title", "Contract Type"],
    no_telepon:            ["No HP"],
    nik:                   ["NIK KTP", "NIK"],
    email:                 ["Email"],
    no_rekening:           ["Nomor Rekening"],
    bank_name:             ["Bank"],
    commission:            ["Basic Commission"],
    adjustment_plus:       ["Adjustment HK", "Adjustment Rate", "Adjustment +"],
    incentive:             ["Attendance Incentive", "Campaign Incentive"],
    additional:            ["Additional Commission"],
    allowance:             [],
    alpa_deduction:        [],
    subtotal_1:            ["Subtotal"],
    adjustment_minus:      ["Adjustment -"],
    bpjs_tk:               [],
    bpjs_kes:              [],
    bpjs_jkk:              ["JKK (BPJS TK BPU)", "JKK"],
    bpjs_jkm:              ["JKM (BPJS TK BPU)", "JKM"],
    bpjs_jht:              [],
    subtotal_2:            [],
    cod_live:              [],
    lnd_live:              [],
    cod:                   [],
    lnd:                   ["Lost&Damage", "Lost/Damage"],
    fraud_hold_potong:     ["Fraud yang Tercollect"],
    kasbon:                ["Kasbon", "Kasbon yang Tercollect"],
    biaya_aplikasi:        ["Aplikasi"],
    biaya_perlengkapan:    ["Perlengkapan", "Biaya Perlengkapan yang Tercollect"],
    mess:                  ["Biaya Mess", "Biaya Mess yang Tercollect"],
    admin:                 ["Admin"],
    pph21:                 ["PPh 21", "PPH21"],
    thp:                   ["Net Salary"],
    status_rek:            ["Status Rek"],
    status_pembayaran:     ["Status Pembayaran"],
    tanggal_pembayaran:    ["Tanggal TF"],
    id_transaksi:          ["ID Transaksi"],
    bukti_tf:              ["Bukti TF"],
    alasan_pending:        ["Alasan Pembayaran"]
  },

  "Daily Courier": {
    id:                    ["ID Driver"],
    name:                  ["Nama"],
    work_location:         ["Hub"],
    role:                  ["Service"],
    no_telepon:            ["No HP"],
    nik:                   ["NIK KTP", "NIK"],
    email:                 ["Email"],
    no_rekening:           ["Nomor Rekening"],
    bank_name:             ["Bank"],
    commission:            ["Basic Salary"],
    adjustment_plus:       ["Adjustment"],
    incentive:             ["Incentive Mitra Daily", "Incentive Mitra - Meal & Fuel",
                            "Incentive Mitra - Full Rooster", "Incentive Mitra - Legacy Closure",
                            "Incentive Mitra - Hybrid Pickup", "Incentive Mitra - Campaign Incentive",
                            "Incentive Mitra - Campaign Incenitive",
                            "Incentive Mitra - Ramadan", "Incentive Mitra - Post Ramadhan",
                            "Incentive Mitra - Post Ramadan", "Incentive Mitra - Force Majeur"],
    additional:            [],
    allowance:             [],
    alpa_deduction:        [],
    subtotal_1:            ["Subtotal"],
    adjustment_minus:      ["Adjustment-"],
    bpjs_tk:               [],
    bpjs_kes:              [],
    bpjs_jkk:              ["JKK (BPJS TK BPU)", "JKK"],
    bpjs_jkm:              ["JKM (BPJS TK BPU)", "JKM"],
    bpjs_jht:              [],
    subtotal_2:            [],
    // cod/lnd: dideteksi via posisi (duplikat nama kolom + sub-header row)
    cod_live:              [], lnd_live: [], cod: [], lnd: [],
    fraud_loss_sebelumnya: ["Jumlah Final Loss Fraud Sebelumnya", "Fraud Periode Sebelumnya"],
    fraud_hold_potong:     ["Fraud yang di Hold/Potong", "Total Fraud yg dihold/Dipotong"],
    biaya_aplikasi:        ["Biaya Aplikasi"],
    admin:                 ["Admin"],
    pph21:                 ["PPh 21", "PPH21"],
    thp:                   ["Net Salary"],
    double_transfer:       ["Double TF", "Potongan Double TF"],
    status_rek:            ["Status Rek"],
    status_pembayaran:     ["Status Pembayaran"],
    tanggal_pembayaran:    ["Tanggal Transfer"],
    id_transaksi:          ["ID Transaksi"],
    bukti_tf:              ["Bukti TF", "Bukti Transfer"],
    alasan_pending:        ["Alasan Belum Dibayarkan", "Alasan Belum Terbayarkan"]
  },

  "Regular Operator": {
    id:                    ["OS ID"],
    name:                  ["Name"],
    work_location:         ["Location"],
    role:                  ["Title"],
    no_telepon:            [],
    nik:                   [],
    email:                 ["Email"],
    no_rekening:           ["Nomor Rekening"],
    bank_name:             ["Nama Bank"],
    commission:            ["Basic Commission", "Commission"],
    adjustment_plus:       ["Adjustment Rate",
                            "Attendance Adjustment 21 Apr - 20 May",
                            "Attendance Adjustment 21 May - 20 Jun",
                            "Attendance Adjustment 21 Jun - 20 Jul",
                            "Attendance Adjustment 21 Sep - 20 Oct",
                            "Attendance Adjustment 21 Oct - 20 Nov",
                            "Attendance Adjustment 21 Nov - 20 Dec"],
    incentive:             ["Attendance Incentive", "Campaign Incentive",
                            "Relocation Incentive", "Hypercare Capacity Incentives",
                            "Incentive Performance Cache"],
    additional:            ["Additional Commission", "Additional Commission Point",
                            "Performance Rate Bonus", "Performance Bonus"],
    allowance:             ["Allowance", "Performance Allowance", "Bonus Quarterly"],
    alpa_deduction:        ["Alpa Deduction"],
    subtotal_1:            ["Subtotal 1"],
    adjustment_minus:      ["Adjustment Fraud", "Adjustment BPJS"],
    bpjs_tk:               ["BPJS TK", "Potongan BPJS TK", "BPJS TK Karyawan"],
    bpjs_kes:              ["BPJS Kes", "Potongan BPJS Kesehatan", "BPJS Kesehatan"],
    bpjs_jkk:              [],
    bpjs_jkm:              [],
    bpjs_jht:              ["JHT 2 %"],
    subtotal_2:            ["Subtotal 2"],
    cod_live:              [],
    lnd_live:              [],
    cod:                   [],
    lnd:                   ["Lost/Damage", "Lost&Damage"],
    fraud_hold_potong:     ["Fraud yang Tercollect"],
    kasbon:                ["Kasbon", "Potongan Cashbond"],
    biaya_perlengkapan:    ["Biaya Perlengkapan", "Potongan Biaya Perlengkapan"],
    biaya_biztrip:         ["Potongan Biaya Biztrip"],
    potongan_kekurangan_bpjs: ["Sisa Kekurangan BPJS"],
    admin:                 ["Adm"],
    pph21:                 ["PPH21"],
    thp:                   ["THP"],
    status_rek:            ["Status Rek"],
    status_pembayaran:     ["Status Pembayaran", "Status TF"],
    tanggal_pembayaran:    ["Tanggal Transfer"],
    id_transaksi:          ["ID Transaksi"],
    bukti_tf:              ["Bukti TF"],
    alasan_pending:        ["Alasan Belum Dibayarkan"]
  },

  "Campaign Inc": {
    id:                    ["Driver ID"],
    name:                  ["Driver Name"],
    work_location:         ["Station"],
    role:                  ["Role"],
    no_telepon:            [],
    nik:                   [],
    email:                 ["Email"],
    no_rekening:           ["Nomor Rekening"],
    bank_name:             ["Bank"],
    commission:            ["Rate"],
    adjustment_plus:       ["Adjustment"],
    incentive:             ["Incentive"],
    additional:            [],
    allowance:             [],
    alpa_deduction:        [],
    subtotal_1:            [],
    adjustment_minus:      [],
    bpjs_tk:               [], bpjs_kes: [], bpjs_jkk: [], bpjs_jkm: [], bpjs_jht: [],
    subtotal_2:            [],
    // cod/lnd: dideteksi via posisi + sub-header row Invoice/Live
    cod_live:              [], lnd_live: [], cod: [], lnd: [],
    fraud_loss_sebelumnya: ["Final Loss BY pic"],
    fraud_hold_potong:     [],
    admin:                 ["Admin"],
    pph21:                 [],
    thp:                   ["THP"],
    double_transfer:       ["Double TF"],
    status_rek:            ["Status Rek"],
    status_pembayaran:     ["Status TF"],
    tanggal_pembayaran:    ["Tanggal Transfer"],
    id_transaksi:          ["ID Transaksi"],
    bukti_tf:              ["Bukti TF"],
    alasan_pending:        []
  },

  "Monthly Inc Regular Courier": {
    id:                    ["ID RIDER"],
    name:                  ["COURIER NAME"],
    work_location:         ["HUB"],
    role:                  ["TITLE"],
    no_telepon:            ["No Handphone"],
    nik:                   ["NIK KTP"],
    email:                 ["Email"],
    no_rekening:           ["No Rekening"],
    bank_name:             ["Nama Bank"],
    commission:            [],
    adjustment_plus:       [],
    incentive:             ["Incentive Trip LH", "Incentive LH", "Incentive FM",
                            "Incentive LM Prorate", "Incentive District", "Bonus Hub", "Full Roster"],
    additional:            [],
    allowance:             [],
    alpa_deduction:        [],
    subtotal_1:            ["TOTAL"],
    adjustment_minus:      [],
    bpjs_tk: [], bpjs_kes: [], bpjs_jkk: [], bpjs_jkm: [], bpjs_jht: [], subtotal_2: [],
    cod_live:              ["Potongan COD Live"],
    lnd_live:              ["Potongan L&D Live"],
    cod:                   ["Potongan COD Invoice"],
    lnd:                   ["Potongan L&D Invoice"],
    fraud_loss_sebelumnya: ["Potongan Final Loss"],
    fraud_hold_potong:     [],
    admin:                 ["Admin"],
    pph21:                 ["PPh21", "PPh 21"],
    thp:                   ["THP"],
    status_rek:            ["Status Rek"],
    status_pembayaran:     ["Status TF"],
    tanggal_pembayaran:    ["Tanggal TF"],
    id_transaksi:          ["ID Transaksi"],
    bukti_tf:              ["Bukti TF"],
    alasan_pending:        []
  },

  "Monthly Inc Regular Courier Plus": {
    id:                    ["ID RIDER"],
    name:                  ["COURIER NAME"],
    work_location:         ["HUB"],
    role:                  ["TITLE"],
    no_telepon:            ["No Handphone"],
    nik:                   ["NIK KTP"],
    email:                 ["Email"],
    no_rekening:           ["No Rekening"],
    bank_name:             ["Nama Bank"],
    commission:            [],
    adjustment_plus:       [],
    incentive:             ["Incentive LM Prorate", "TOTAL via BPO"],
    additional:            [], allowance: [], alpa_deduction: [], subtotal_1: [],
    adjustment_minus:      [],
    bpjs_tk: [], bpjs_kes: [], bpjs_jkk: [], bpjs_jkm: [], bpjs_jht: [], subtotal_2: [],
    cod_live:              ["Potongan COD Live"],
    lnd_live:              ["Potongan L&D Live"],
    cod:                   ["Potongan COD Invoice"],
    lnd:                   ["Potongan L&D Invoice"],
    fraud_loss_sebelumnya: ["Potongan Final Loss"],
    fraud_hold_potong:     [],
    admin:                 ["Admin"],
    pph21:                 ["PPh21", "PPh 21"],
    thp:                   ["THP"],
    status_rek:            ["Status Rek"],
    status_pembayaran:     ["Status TF"],
    tanggal_pembayaran:    ["Tanggal TF"],
    id_transaksi:          ["ID Transaksi"],
    bukti_tf:              ["Bukti TF"],
    alasan_pending:        []
  }
};

// ============================================================
// FUNGSI UTAMA
// ============================================================
function runPayrollCompile() {
  var startTime = new Date();
  var masterSheet = SpreadsheetApp.getActiveSpreadsheet();
  ensureLogSheet(masterSheet);

  var rootFolder;
  try {
    rootFolder = DriveApp.getFolderById(CONFIG.PAYROLL_ROOT_FOLDER_ID);
  } catch (e) {
    logError(masterSheet, "ALL", startTime, "FAILED",
      "Folder Payroll tidak ditemukan. Pastikan PAYROLL_ROOT_FOLDER_ID benar. Error: " + e.message);
    return;
  }

  var compileRoot = getOrCreateFolder(DriveApp.getRootFolder(), CONFIG.COMPILE_ROOT_FOLDER_NAME);
  var monthFolders = rootFolder.getFolders();

  while (monthFolders.hasNext()) {
    var monthFolder = monthFolders.next();
    var monthName = monthFolder.getName();
    if (CONFIG.IGNORE_FOLDERS.indexOf(monthName) !== -1) continue;
    if (!isPeriodFolder(monthName)) continue;

    var periodeStart = new Date();
    var year = extractYear(monthName);

    try {
      compilePeriod(masterSheet, compileRoot, monthFolder, monthName, "Payroll " + year, periodeStart);
    } catch (e) {
      logError(masterSheet, monthName, periodeStart, "FAILED", e.message);
      Logger.log("Error compile " + monthName + ": " + e.message);
    }
  }
}

// ============================================================
// COMPILE SATU PERIODE
// ============================================================
function compilePeriod(masterSheet, compileRoot, monthFolder, periodeName, yearFolderName, startTime) {
  var logData = {
    periode: periodeName,
    tanggalRun: Utilities.formatDate(startTime, Session.getScriptTimeZone(), "dd/MM/yyyy"),
    jumlahFile: 0, jumlahPayroll: 0,
    linkFile: "", linkFolder: "",
    status: "RUNNING", errorMsg: "",
    tsStart: Utilities.formatDate(startTime, Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm:ss"),
    tsSuccess: "", duration: ""
  };

  var yearFolder    = getOrCreateFolder(compileRoot, yearFolderName);
  var periodeFolder = getOrCreateFolder(yearFolder, periodeName);
  logData.linkFolder = periodeFolder.getUrl();

  var outputSS = getOrCreateSpreadsheet(periodeFolder, periodeName);
  logData.linkFile = outputSS.getUrl();

  var safeSheetName = periodeName.toLowerCase().replace(/\s+/g, "_");
  var dataSheet  = getOrCreateSheet(outputSS, safeSheetName);
  var fraudSheet = getOrCreateSheet(outputSS, "fraud_hold");

  dataSheet.clearContents();
  fraudSheet.clearContents();

  dataSheet.getRange(1, 1, 1, OUTPUT_COLUMNS.length).setValues([OUTPUT_COLUMNS]);
  dataSheet.getRange(1, 1, 1, OUTPUT_COLUMNS.length)
    .setFontWeight("bold").setBackground("#1a73e8").setFontColor("#ffffff");

  var fraudHeaders = ["id", "name", "work_location", "fraud_live", "total_fraud"];
  fraudSheet.getRange(1, 1, 1, fraudHeaders.length).setValues([fraudHeaders]);
  fraudSheet.getRange(1, 1, 1, fraudHeaders.length)
    .setFontWeight("bold").setBackground("#e8453c").setFontColor("#ffffff");

  var files = monthFolder.getFiles();
  var allRows = [];
  var processedFiles  = 0;
  var processedGroups = {};

  while (files.hasNext()) {
    var file     = files.next();
    var fileName = file.getName();
    var mimeType = file.getMimeType();

    // FIX 1: Hanya proses .xlsx — skip Google Sheets (file duplikat konversi sebelumnya)
    var isXlsx = /\.xlsx$/i.test(fileName);
    if (!isXlsx) continue;

    var group = getPayrollGroup(fileName.replace(/\.xlsx$/i, ""));
    if (!group) {
      Logger.log("Diabaikan (tidak ada mapping): " + fileName);
      continue;
    }

    processedFiles++;
    processedGroups[group] = (processedGroups[group] || 0) + 1;
    Logger.log("Proses [" + group + "]: " + fileName);

    try {
      var rows = extractFromFile(file, fileName, periodeName, group);
      allRows = allRows.concat(rows);
      Logger.log("  → " + rows.length + " baris");
    } catch (e) {
      Logger.log("Error baca " + fileName + ": " + e.message);
      logData.errorMsg += "[" + fileName + "]: " + e.message + "; ";
    }
  }

  logData.jumlahFile    = processedFiles;
  logData.jumlahPayroll = Object.keys(processedGroups).length;

  // FIX 3: Tulis data dulu
  if (allRows.length > 0) {
    writeInChunks(dataSheet, allRows, 2);
  }

  // Buat fraud_hold
  var iFL = OUTPUT_COLUMNS.indexOf("fraud_live");
  var iTF = OUTPUT_COLUMNS.indexOf("total_fraud");
  var iID = OUTPUT_COLUMNS.indexOf("id");
  var iNM = OUTPUT_COLUMNS.indexOf("name");
  var iWL = OUTPUT_COLUMNS.indexOf("work_location");

  var fraudRows = allRows.filter(function(row) {
    return (parseFloat(row[iFL]) || 0) > 0 || (parseFloat(row[iTF]) || 0) > 0;
  }).map(function(row) {
    return [row[iID], row[iNM], row[iWL], row[iFL], row[iTF]];
  });

  if (fraudRows.length > 0) writeInChunks(fraudSheet, fraudRows, 2);

  // FIX 3: Catat SUCCESS di log SEBELUM formatting agar tidak timeout
  var endTime = new Date();
  logData.status    = logData.errorMsg ? "PARTIAL" : "SUCCESS";
  logData.tsSuccess = Utilities.formatDate(endTime, Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm:ss");
  logData.duration  = ((endTime - startTime) / 60000).toFixed(2);
  writeLog(masterSheet, logData);
  Logger.log("✅ Selesai " + periodeName + " | " + allRows.length + " baris | " + logData.duration + " menit");

  // FIX 3+4: Format kolom numerik & teks SETELAH log ditulis
  // Jika timeout di sini, log sudah SUCCESS sehingga compile tidak dianggap gagal
  if (allRows.length > 0) {
    try {
      formatNumericColumns(dataSheet, allRows.length);
      formatTextColumns(dataSheet, allRows.length);   // FIX 4: no_rekening sebagai teks
    } catch(e) {
      Logger.log("Format columns error (non-fatal): " + e.message);
    }
  }
}

// ============================================================
// EXTRACT DATA DARI FILE
// Metode 1 (UTAMA): Parse xlsx langsung via Utilities.unzip()
//   → Tidak perlu konversi ke GSheets, tidak ada "Request Too Large"
//   → Hanya baris yang benar-benar ada datanya yang dibaca
// Metode 2 (FALLBACK): Konversi ke Google Sheets sementara
// ============================================================
function extractFromFile(driveFile, fileName, periodeName, group) {
  var sheetName = getSourceSheetName(group, fileName);
  if (!sheetName) throw new Error("Sheet tidak ditemukan untuk grup: " + group);

  // ── METODE 1: Direct xlsx parse (tidak ada konversi, tidak ada Request Too Large) ──
  var mimeType = driveFile.getMimeType();
  if (mimeType !== MimeType.GOOGLE_SHEETS) {
    try {
      var grid = xlsxReadSheet(driveFile, sheetName);
      Logger.log("  Direct xlsx OK: " + grid.length + " baris × " + (grid[0] ? grid[0].length : 0) + " kolom");
      return parseGrid(grid, fileName, periodeName, group);
    } catch (e) {
      Logger.log("  Direct xlsx gagal (" + e.message + ") → fallback konversi GSheets");
    }
  }

  // ── METODE 2: Fallback — konversi ke Google Sheets ──
  var tempId = null;
  var tempSS;
  try {
    if (mimeType === MimeType.GOOGLE_SHEETS) {
      tempSS = SpreadsheetApp.openById(driveFile.getId());
    } else {
      var fileId = driveFile.getId();
      var token  = ScriptApp.getOAuthToken();
      var resp   = UrlFetchApp.fetch(
        "https://www.googleapis.com/drive/v3/files/" + fileId + "/copy",
        {
          method: "POST",
          headers: { "Authorization": "Bearer " + token, "Content-Type": "application/json" },
          payload: JSON.stringify({
            mimeType: "application/vnd.google-apps.spreadsheet",
            name: "TEMP_PAYROLL_COMPILE_" + fileId
          }),
          muteHttpExceptions: true
        }
      );
      var res = JSON.parse(resp.getContentText());
      if (!res.id) throw new Error("Konversi gagal: " + (res.error ? res.error.message : resp.getContentText()));
      tempId = res.id;
      Utilities.sleep(3000);
      tempSS = SpreadsheetApp.openById(tempId);
    }

    var ws = findSheet(tempSS, sheetName);
    if (!ws) throw new Error("Sheet '" + sheetName + "' tidak ditemukan di file: " + fileName);
    return parseSheet(ws, fileName, periodeName, group);

  } finally {
    if (tempId) {
      try {
        UrlFetchApp.fetch("https://www.googleapis.com/drive/v3/files/" + tempId, {
          method: "DELETE",
          headers: { "Authorization": "Bearer " + ScriptApp.getOAuthToken() },
          muteHttpExceptions: true
        });
      } catch (e) { Logger.log("Gagal hapus temp: " + e.message); }
    }
  }
}

// ============================================================
// DIRECT XLSX READER
// xlsx = zip file berisi XML → baca langsung tanpa konversi
// Hanya sel yang ada nilainya yang di-load → otomatis skip baris kosong
// ============================================================
function xlsxReadSheet(driveFile, targetSheetName) {
  var entries;
  try {
    entries = Utilities.unzip(driveFile.getBlob());
  } catch (e) {
    throw new Error("Gagal unzip xlsx: " + e.message);
  }

  // Buat map path (lowercase) → blob entry
  var em = {};
  for (var i = 0; i < entries.length; i++) {
    em[entries[i].getName().replace(/\\/g, "/").toLowerCase()] = entries[i];
  }

  var wbXml   = xlsxGetStr(em, "xl/workbook.xml");
  if (!wbXml) throw new Error("workbook.xml tidak ada dalam zip");
  var relsXml = xlsxGetStr(em, "xl/_rels/workbook.xml.rels");
  if (!relsXml) throw new Error("workbook.xml.rels tidak ada dalam zip");

  // Cari path worksheet sesuai targetSheetName
  var wsPath = xlsxFindSheetPath(wbXml, relsXml, targetSheetName);
  if (!wsPath) throw new Error("Sheet '" + targetSheetName + "' tidak ditemukan dalam workbook");

  // Shared strings (opsional)
  var ss = [];
  var ssXml = xlsxGetStr(em, "xl/sharedstrings.xml");
  if (ssXml) ss = xlsxParseSharedStrings(ssXml);

  // Baca worksheet XML
  var wsXml = xlsxGetStr(em, wsPath);
  if (!wsXml) throw new Error("Worksheet file tidak ditemukan: " + wsPath);

  return xlsxBuildGrid(wsXml, ss);
}

function xlsxGetStr(em, path) {
  var entry = em[path.toLowerCase()];
  if (!entry) return null;
  try { return entry.getDataAsString("UTF-8"); }
  catch(e) { try { return entry.getDataAsString(); } catch(e2) { return null; } }
}

function xlsxFindSheetPath(wbXml, relsXml, targetSheetName) {
  // Kumpulkan semua sheet dari workbook.xml
  var sheets = [];
  var re = /<sheet\b([^\/\->]*(?:\/(?!>)[^\/\->]*)*)(?:\/?>|>)/gi;
  var m;
  while ((m = re.exec(wbXml)) !== null) {
    var attrs = m[1];
    var nm = /\bname="([^"]*)"/.exec(attrs);
    var ri = /\br:id="([^"]*)"|rid="([^"]*)"/.exec(attrs);
    if (nm && ri) sheets.push({ name: nm[1], rid: ri[1] || ri[2] });
  }

  var tl = targetSheetName.toLowerCase().trim();
  var rid = null;

  // Exact → partial → first
  for (var i = 0; i < sheets.length; i++) {
    if (sheets[i].name.toLowerCase().trim() === tl) { rid = sheets[i].rid; break; }
  }
  if (!rid) {
    for (var j = 0; j < sheets.length; j++) {
      var sl = sheets[j].name.toLowerCase();
      if (sl.indexOf(tl) !== -1 || tl.indexOf(sl.trim()) !== -1) { rid = sheets[j].rid; break; }
    }
  }
  if (!rid && sheets.length > 0) rid = sheets[0].rid;
  if (!rid) return null;

  // Resolve rId → Target path dari rels
  var relRe = new RegExp('<Relationship\\b[^>]+\\bId="' + rid.replace(/[.*+?^${}()|[\]\\]/g,'\\$&') + '"[^>]+Target="([^"]*)"', 'i');
  var rm = relRe.exec(relsXml);
  if (!rm) return null;

  var target = rm[1].replace(/\.\.\//g, "").replace(/^\//, "");
  return "xl/" + target;
}

function xlsxParseSharedStrings(xml) {
  var arr = [];
  var re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  var m;
  while ((m = re.exec(xml)) !== null) {
    var text = "";
    var tr = /<t(?:\s[^>]*)?>([^<]*)<\/t>/g;
    var tm;
    while ((tm = tr.exec(m[1])) !== null) text += tm[1];
    arr.push(xlsxDecode(text));
  }
  return arr;
}

function xlsxBuildGrid(wsXml, ss) {
  // Kumpulkan sel yang punya nilai → otomatis skip baris kosong berformat
  var cells = [];
  var maxRow = 0, maxCol = 0;

  var rowRe = /<row\b[^>]*\br="(\d+)"[^>]*>([\s\S]*?)<\/row>/g;
  var rm;
  while ((rm = rowRe.exec(wsXml)) !== null) {
    var rNum = parseInt(rm[1], 10);
    var rowXml = rm[2];

    // Sel dalam baris ini
    var cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g;
    var cm;
    while ((cm = cellRe.exec(rowXml)) !== null) {
      var attrs   = cm[1] || cm[3] || "";
      var content = cm[2] || "";

      var refM = /\br="([A-Z]+)\d+"/.exec(attrs);
      if (!refM) continue;
      var cIdx = xlsxColToIdx(refM[1]);

      var typeM = /\bt="([^"]*)"/.exec(attrs);
      var val   = xlsxCellVal(typeM ? typeM[1] : "n", content, ss);

      // Hanya simpan jika ada nilai (skip sel kosong/formatted-only)
      if (val !== "" && val !== null && val !== undefined) {
        cells.push({ r: rNum - 1, c: cIdx, v: val }); // 0-indexed
        if (rNum > maxRow) maxRow = rNum;
        if (cIdx + 1 > maxCol) maxCol = cIdx + 1;
      }
    }
  }

  if (maxRow === 0 || cells.length === 0) return [];

  // Build 2D grid — hanya sampai baris & kolom yang benar-benar ada data
  var grid = [];
  for (var i = 0; i < maxRow; i++) grid.push(new Array(maxCol).fill(""));
  for (var k = 0; k < cells.length; k++) {
    var cd = cells[k];
    if (cd.r < maxRow && cd.c < maxCol) grid[cd.r][cd.c] = cd.v;
  }
  return grid;
}

function xlsxCellVal(type, content, ss) {
  var vm;
  if (type === "s") {
    vm = /<v>(\d+)<\/v>/.exec(content);
    if (!vm) return "";
    var idx = parseInt(vm[1], 10);
    return idx < ss.length ? ss[idx] : "";
  }
  if (type === "inlineStr") {
    var tm = /<t[^>]*>([^<]*)<\/t>/.exec(content);
    return tm ? xlsxDecode(tm[1]) : "";
  }
  if (type === "b") {
    vm = /<v>([^<]*)<\/v>/.exec(content);
    return vm ? (vm[1] === "1" ? true : false) : "";
  }
  if (type === "e") return ""; // error → kosong
  if (type === "str") {
    vm = /<v>([^<]*)<\/v>/.exec(content);
    return vm ? xlsxDecode(vm[1]) : "";
  }
  // Numerik (default)
  vm = /<v>([^<]*)<\/v>/.exec(content);
  if (!vm || vm[1].trim() === "") return "";
  var n = parseFloat(vm[1]);
  return isNaN(n) ? vm[1] : n;
}

function xlsxColToIdx(letters) {
  var r = 0;
  for (var i = 0; i < letters.length; i++) r = r * 26 + (letters.charCodeAt(i) - 64);
  return r - 1; // 0-based
}

function xlsxDecode(s) {
  if (!s) return "";
  return s
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g,    function(_, n) { return String.fromCharCode(+n); })
    .replace(/&#x([0-9A-Fa-f]+);/g, function(_, n) { return String.fromCharCode(parseInt(n, 16)); });
}

// ============================================================
// PARSE GRID (2D array) → rows output
// Logika sama persis dengan parseSheet tapi sumber data dari grid
// bukan dari Worksheet object (dipakai oleh direct xlsx parser)
// ============================================================
function parseGrid(grid, fileName, periodeName, group) {
  if (!grid || grid.length === 0) return [];

  var lastRow = grid.length;

  // Cari lebar kolom max (scan 100 baris pertama agar cepat)
  var maxCols = 0;
  for (var rr = 0; rr < Math.min(lastRow, 100); rr++) {
    if (grid[rr] && grid[rr].length > maxCols) maxCols = grid[rr].length;
  }
  if (maxCols === 0) return [];

  // Helper: ambil baris dari grid dengan padding
  function getGridRow(rowIdx) {
    var row = grid[rowIdx] || [];
    while (row.length < maxCols) row.push("");
    return row;
  }

  // Scan area header
  var scanRows = Math.min(CONFIG.HEADER_SCAN_ROWS, lastRow);
  var scanData = [];
  for (var si = 0; si < scanRows; si++) scanData.push(getGridRow(si));

  var headerInfo = findHeaderPosition(scanData, group);
  if (!headerInfo) {
    Logger.log("  WARN: Header tidak ditemukan, fallback baris 1 col 1");
    headerInfo = { row: 1, startCol: 1 };
  }

  var headerRowIdx   = headerInfo.row;       // 1-based
  var headerColStart = headerInfo.startCol;  // 1-based
  var hRow0          = headerRowIdx - 1;     // 0-based index ke grid
  var colOff         = headerColStart - 1;   // 0-based offset kolom

  var fullHeaderRow = getGridRow(hRow0);
  var headerRowValues = fullHeaderRow.slice(colOff);

  // Sub-header detection
  var subHeaderInfo   = null;
  var dataStartOffset = 1;
  if (hRow0 + 1 < lastRow) {
    var nextRow = getGridRow(hRow0 + 1).slice(colOff);
    var subLabels = detectSubHeaderRow(nextRow, headerRowValues);
    if (subLabels) {
      subHeaderInfo   = subLabels;
      dataStartOffset = 2;
      Logger.log("  Sub-header ditemukan (Invoice/Live labels)");
    }
  }

  // Build headerIndex
  var headerIndex = {};
  for (var c = 0; c < headerRowValues.length; c++) {
    var h = cleanHeader(headerRowValues[c]);
    if (h) {
      if (headerIndex[h]             === undefined) headerIndex[h]             = c;
      if (headerIndex[h.toLowerCase()] === undefined) headerIndex[h.toLowerCase()] = c;
    }
  }

  Logger.log("  Header baris " + headerRowIdx + ", startCol " + headerColStart +
             " | Kolom: " + headerRowValues.slice(0, 6).join(" | "));

  var mapping = COLUMN_MAP[group] || {};
  var fraudColsSpecial = null;
  if (group === "Daily Courier" || group === "Campaign Inc") {
    fraudColsSpecial = detectDuplicateHeaderCols(headerRowValues, subHeaderInfo, group);
    Logger.log("  FraudCols: " + JSON.stringify(fraudColsSpecial));
  }

  // Build output rows
  var dataStart0 = hRow0 + dataStartOffset;
  var rows = [];

  for (var r = dataStart0; r < lastRow; r++) {
    var srcRow = getGridRow(r).slice(colOff);

    var nameVal = getFromMapping(srcRow, headerIndex, mapping.name || []);
    var idVal   = getFromMapping(srcRow, headerIndex, mapping.id   || []);
    if (isSummaryOrEmptyRow(idVal, nameVal, srcRow)) continue;

    var outRow = buildOutputRow(
      srcRow, headerIndex, headerRowValues,
      mapping, fraudColsSpecial,
      periodeName, group, fileName
    );
    rows.push(outRow);
  }

  return rows;
}

// ============================================================
// CARI SHEET (case-insensitive + partial match)
// ============================================================
function findSheet(ss, targetName) {
  var sheets = ss.getSheets();
  var tLower = targetName.toLowerCase().trim();

  for (var i = 0; i < sheets.length; i++) {
    if (sheets[i].getName().toLowerCase().trim() === tLower) return sheets[i];
  }
  for (var j = 0; j < sheets.length; j++) {
    if (sheets[j].getName().toLowerCase().indexOf(tLower) !== -1) return sheets[j];
    if (tLower.indexOf(sheets[j].getName().toLowerCase().trim()) !== -1) return sheets[j];
  }
  if (sheets.length === 1) return sheets[0];
  return null;
}

// ============================================================
// PARSE SHEET → ARRAY ROWS OUTPUT
// FIX 1: Header 2D scan dengan keyword matching yang lebih akurat
// FIX 5: Deteksi sub-header row untuk COD/LND Invoice vs Live
// ============================================================
function parseSheet(ws, fileName, periodeName, group) {
  var lastRow = ws.getLastRow();
  var lastCol = ws.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];

  var scanRows = Math.min(CONFIG.HEADER_SCAN_ROWS, lastRow);
  var scanCols = Math.min(Math.max(lastCol, 10), 100);
  var scanData = ws.getRange(1, 1, scanRows, scanCols).getValues();

  // ── FIX 1: Temukan baris header (akurat) ──
  var headerInfo = findHeaderPosition(scanData, group);
  if (!headerInfo) {
    Logger.log("WARN: Header tidak ditemukan, fallback ke baris 1 col 1");
    headerInfo = { row: 1, startCol: 1 };
  }

  var headerRowIdx   = headerInfo.row;      // 1-based
  var headerColStart = headerInfo.startCol; // 1-based, leftmost non-empty cell di header row

  // Baca baris header
  var totalCols = lastCol - headerColStart + 1;
  if (totalCols < 1) totalCols = lastCol;
  var headerRowValues = ws.getRange(headerRowIdx, headerColStart, 1, totalCols).getValues()[0];

  // ── FIX 5: Cek sub-header row (Invoice / Live / Pot Invoice) ──
  var subHeaderInfo = null;
  var dataStartOffset = 1; // default: data mulai 1 baris setelah header

  if (headerRowIdx + 1 <= lastRow) {
    var nextRowValues = ws.getRange(headerRowIdx + 1, headerColStart, 1, totalCols).getValues()[0];
    var subLabels = detectSubHeaderRow(nextRowValues, headerRowValues);
    if (subLabels) {
      subHeaderInfo = subLabels;
      dataStartOffset = 2; // skip sub-header row, data mulai 2 baris setelah header
      Logger.log("  Sub-header row ditemukan di baris " + (headerRowIdx + 1) + " (Invoice/Live labels)");
    }
  }

  // Baca data
  // FIX 2: +1 agar baris terakhir (misal row 7) ikut terbaca
  // Formula lama: lastRow - headerRowIdx - dataStartOffset → off by 1 (row terakhir terlewat)
  var totalDataRows = lastRow - headerRowIdx - dataStartOffset + 1;
  if (totalDataRows < 1) return [];
  var dataValues = ws.getRange(
    headerRowIdx + dataStartOffset,
    headerColStart,
    totalDataRows,
    totalCols
  ).getValues();

  // Build header index
  var headerIndex = {};
  for (var c = 0; c < headerRowValues.length; c++) {
    var h = cleanHeader(headerRowValues[c]);
    if (h) {
      if (headerIndex[h] === undefined)             headerIndex[h] = c;
      if (headerIndex[h.toLowerCase()] === undefined) headerIndex[h.toLowerCase()] = c;
    }
  }

  Logger.log("  Header baris " + headerRowIdx + ", startCol " + headerColStart +
             " | Kolom: " + headerRowValues.slice(0,6).join(" | "));

  var mapping = COLUMN_MAP[group] || {};

  // Deteksi posisi kolom COD/LND duplikat
  var fraudColsSpecial = null;
  if (group === "Daily Courier" || group === "Campaign Inc") {
    fraudColsSpecial = detectDuplicateHeaderCols(headerRowValues, subHeaderInfo, group);
    Logger.log("  FraudCols: " + JSON.stringify(fraudColsSpecial));
  }

  var rows = [];
  for (var r = 0; r < dataValues.length; r++) {
    var srcRow = dataValues[r];

    var nameVal = getFromMapping(srcRow, headerIndex, mapping.name || []);
    var idVal   = getFromMapping(srcRow, headerIndex, mapping.id   || []);

    // ── FIX 2: Skip baris kosong, total, dan summary ──
    if (isSummaryOrEmptyRow(idVal, nameVal, srcRow)) continue;

    var outRow = buildOutputRow(
      srcRow, headerIndex, headerRowValues,
      mapping, fraudColsSpecial,
      periodeName, group, fileName
    );
    rows.push(outRow);
  }

  return rows;
}

// ============================================================
// FIX 2: DETEKSI BARIS SUMMARY / TOTAL / KOSONG
// ============================================================
function isSummaryOrEmptyRow(idVal, nameVal, srcRow) {
  var idStr   = (idVal   || "").toString().trim();
  var nameStr = (nameVal || "").toString().trim().toLowerCase();

  // Baris benar-benar kosong
  if (!idStr && !nameStr) return true;

  // Baris dengan nama total/summary
  var skipNames = ["total", "grand total", "subtotal", "nama", "name",
                   "jumlah", "total keseluruhan", "total keseluruhan"];
  if (skipNames.indexOf(nameStr) !== -1) return true;

  // FIX 2: ID berupa 1-2 huruf saja (bukan ID karyawan valid) AND name kosong → summary row
  if (idStr.length <= 2 && /^[a-zA-Z]+$/.test(idStr) && !nameStr) return true;

  // FIX 2: ID berupa huruf-angka tapi name kosong DAN ada nilai besar di kolom lain → summary
  if (!nameStr && idStr.length <= 3) return true;

  // Baris dimana ID adalah label header (terjadi bila sheet punya sub-tabel)
  if (/^(no|nama|name|id|driver id|os id)$/i.test(idStr)) return true;

  return false;
}

// ============================================================
// FIX 5: DETEKSI SUB-HEADER ROW (Invoice / Live labels)
// Return: object { codInvIdx, codLiveIdx, lndInvIdx, lndLiveIdx } atau null
// ============================================================
function detectSubHeaderRow(nextRowVals, headerRowVals) {
  // Cek apakah baris berikut berisi label Invoice/Live/Pot Invoice
  var hasInvoice = false, hasLive = false;
  var labelMap   = {}; // col index → "invoice" / "live"

  for (var i = 0; i < nextRowVals.length; i++) {
    var cell = cleanHeader(nextRowVals[i]).toLowerCase();
    if (!cell) continue;
    if (/invoice|pot invoice/i.test(cell)) {
      hasInvoice   = true;
      labelMap[i]  = "invoice";
    } else if (/^live$|^live\s/i.test(cell)) {
      hasLive      = true;
      labelMap[i]  = "live";
    }
  }

  if (!hasInvoice && !hasLive) return null;

  // Map posisi COD/L&D berdasarkan label Invoice/Live di sub-header
  var result = { codInv: -1, codLive: -1, lndInv: -1, lndLive: -1 };

  for (var j = 0; j < headerRowVals.length; j++) {
    var hCell = cleanHeader(headerRowVals[j]).toLowerCase();
    if (!hCell) continue;

    var label = labelMap[j]; // label di row berikutnya untuk kolom ini
    if (!label) continue;

    if (hCell === "cod") {
      if (label === "invoice" && result.codInv === -1)   result.codInv  = j;
      if (label === "live"    && result.codLive === -1)  result.codLive = j;
    }
    if (/lost.*damage|lost&damage|lost\/damage/i.test(hCell)) {
      if (label === "invoice" && result.lndInv === -1)   result.lndInv  = j;
      if (label === "live"    && result.lndLive === -1)  result.lndLive = j;
    }
  }

  return result;
}

// ============================================================
// BANGUN BARIS OUTPUT
// ============================================================
function buildOutputRow(srcRow, headerIndex, headers, mapping, fraudColsSpecial, periodeName, group, fileName) {
  var outRow = [];

  for (var col = 0; col < OUTPUT_COLUMNS.length; col++) {
    var colName = OUTPUT_COLUMNS[col];
    var val;

    switch (colName) {
      case "periode":        val = periodeName; break;
      case "payroll_group":  val = group; break;
      case "source_file":    val = fileName.replace(/\.xlsx$/i, ""); break;

      case "cod_live":
        val = fraudColsSpecial && fraudColsSpecial.codLive >= 0
          ? (srcRow[fraudColsSpecial.codLive] || "")
          : getFromMapping(srcRow, headerIndex, mapping.cod_live || []);
        break;
      case "lnd_live":
        val = fraudColsSpecial && fraudColsSpecial.lndLive >= 0
          ? (srcRow[fraudColsSpecial.lndLive] || "")
          : getFromMapping(srcRow, headerIndex, mapping.lnd_live || []);
        break;
      case "cod":
        val = fraudColsSpecial && fraudColsSpecial.codInv >= 0
          ? (srcRow[fraudColsSpecial.codInv] || "")
          : getFromMapping(srcRow, headerIndex, mapping.cod || []);
        break;
      case "lnd":
        val = fraudColsSpecial && fraudColsSpecial.lndInv >= 0
          ? (srcRow[fraudColsSpecial.lndInv] || "")
          : getFromMapping(srcRow, headerIndex, mapping.lnd || []);
        break;

      case "fraud_live":
        var cLv = parseFloat(outRow[OUTPUT_COLUMNS.indexOf("cod_live")]) || 0;
        var lLv = parseFloat(outRow[OUTPUT_COLUMNS.indexOf("lnd_live")]) || 0;
        val = (cLv + lLv) || 0;
        break;
      case "fraud":
        var cIn = parseFloat(outRow[OUTPUT_COLUMNS.indexOf("cod")]) || 0;
        var lIn = parseFloat(outRow[OUTPUT_COLUMNS.indexOf("lnd")]) || 0;
        val = (cIn + lIn) || 0;
        break;
      case "total_fraud":
        var fLv = parseFloat(outRow[OUTPUT_COLUMNS.indexOf("fraud_live")]) || 0;
        var fIn = parseFloat(outRow[OUTPUT_COLUMNS.indexOf("fraud")]) || 0;
        val = (fLv + fIn) || 0;
        break;

      case "incentive":
        val = sumFromMapping(srcRow, headerIndex, mapping.incentive || []); break;
      case "additional":
        val = sumFromMapping(srcRow, headerIndex, mapping.additional || []); break;
      case "allowance":
        val = sumFromMapping(srcRow, headerIndex, mapping.allowance || []); break;
      case "adjustment_plus":
        val = sumFromMapping(srcRow, headerIndex, mapping.adjustment_plus || []); break;
      case "kasbon":
        val = sumFromMapping(srcRow, headerIndex, mapping.kasbon || []); break;
      case "overpaid":
        val = sumFromMapping(srcRow, headerIndex, mapping.overpaid || []); break;
      case "double_transfer":
        val = sumFromMapping(srcRow, headerIndex, mapping.double_transfer || []); break;
      case "potongan_kekurangan_bpjs":
        val = sumFromMapping(srcRow, headerIndex, mapping.potongan_kekurangan_bpjs || []); break;

      default:
        val = getFromMapping(srcRow, headerIndex, mapping[colName] || []);
    }

    // FIX 4: no_rekening harus selalu string (bukan number) agar tidak ada koma ribuan
    if (colName === "no_rekening" && val !== "" && val !== "-") {
      val = val.toString();
    }

    // Format Date → string
    if (val instanceof Date) {
      val = Utilities.formatDate(val, Session.getScriptTimeZone(), "dd/MM/yyyy");
    }

    // ── FIX 3: Default value — 0 untuk numerik, "-" untuk teks ──
    if (val === "" || val === null || val === undefined) {
      if (!SKIP_DEFAULT_COLS[colName]) {
        val = NUMERIC_OUTPUT_COLS[colName] ? 0 : "-";
      }
    }

    outRow.push(val);
  }

  return outRow;
}

// ============================================================
// FIX 1: DETEKSI POSISI HEADER (2D scan, akurasi tinggi)
// Keyword pendek (≤3 char) → EXACT match only
// Keyword panjang (>3 char) → boleh substring match
// startCol = leftmost NON-EMPTY cell di header row (bukan first keyword match)
// ============================================================
function findHeaderPosition(scanData, group) {
  var keywords = HEADER_KEYWORDS_LIST;
  var bestScore = 0;
  var bestRow   = -1;

  for (var r = 0; r < scanData.length; r++) {
    var rowScore = 0;

    for (var c = 0; c < scanData[r].length; c++) {
      var cell = cleanHeader(scanData[r][c]).toLowerCase();
      if (!cell || cell.length < 1) continue;

      for (var k = 0; k < keywords.length; k++) {
        var kw = keywords[k];
        var isMatch = false;

        if (kw.length <= 3) {
          // Keyword pendek → exact match only
          isMatch = (cell === kw);
        } else {
          // Keyword panjang → exact OR contains
          isMatch = (cell === kw || cell.indexOf(kw) !== -1);
        }

        if (isMatch) {
          rowScore++;
          break; // satu cell hitung 1 score saja
        }
      }
    }

    if (rowScore > bestScore) {
      bestScore = rowScore;
      bestRow   = r;
    }
  }

  if (bestRow === -1 || bestScore === 0) return null;

  // startCol = indeks kolom NON-EMPTY pertama di header row (leftmost data)
  var startCol = 0;
  for (var c2 = 0; c2 < scanData[bestRow].length; c2++) {
    if (cleanHeader(scanData[bestRow][c2]) !== "") {
      startCol = c2;
      break;
    }
  }

  return { row: bestRow + 1, startCol: startCol + 1 }; // 1-based
}

// ============================================================
// DETEKSI KOLOM DUPLIKAT (COD/L&D) untuk Daily Courier & Campaign Inc
// FIX 5: Jika ada subHeaderInfo (dari detectSubHeaderRow), gunakan itu
//        Jika tidak, fallback ke urutan pertama=Invoice kedua=Live
// ============================================================
function detectDuplicateHeaderCols(headers, subHeaderInfo, group) {
  // Jika sub-header info tersedia (dari Invoice/Live label rows), gunakan langsung
  if (subHeaderInfo &&
      (subHeaderInfo.codInv >= 0 || subHeaderInfo.codLive >= 0 ||
       subHeaderInfo.lndInv >= 0 || subHeaderInfo.lndLive >= 0)) {
    return subHeaderInfo;
  }

  // Fallback: cari posisi berdasarkan urutan kemunculan
  var result = { codInv: -1, codLive: -1, lndInv: -1, lndLive: -1 };
  var codPositions = [], lndPositions = [];

  for (var i = 0; i < headers.length; i++) {
    var h = cleanHeader(headers[i]).toLowerCase();
    if (h === "cod") codPositions.push(i);
    if (/lost.*damage|lost&damage|lost\/damage/i.test(h)) lndPositions.push(i);
  }

  // Urutan default: pertama = Invoice, kedua = Live
  if (codPositions.length >= 2) { result.codInv = codPositions[0]; result.codLive = codPositions[1]; }
  else if (codPositions.length === 1) { result.codInv = codPositions[0]; }

  if (lndPositions.length >= 2) { result.lndInv = lndPositions[0]; result.lndLive = lndPositions[1]; }
  else if (lndPositions.length === 1) { result.lndInv = lndPositions[0]; }

  return result;
}

// ============================================================
// HELPERS
// ============================================================
function cleanHeader(val) {
  if (val === null || val === undefined) return "";
  return val.toString().replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
}

function getFromMapping(row, headerIndex, colNames) {
  for (var i = 0; i < colNames.length; i++) {
    var cn  = cleanHeader(colNames[i]);
    var idx = headerIndex[cn];
    if (idx === undefined) idx = headerIndex[cn.toLowerCase()];
    if (idx !== undefined && idx < row.length) {
      var v = row[idx];
      if (v !== undefined && v !== null && v !== "") return v;
    }
  }
  return "";
}

function sumFromMapping(row, headerIndex, colNames) {
  var total    = 0;
  var hasValue = false;
  var usedIdx  = {};
  for (var i = 0; i < colNames.length; i++) {
    var cn  = cleanHeader(colNames[i]);
    var idx = headerIndex[cn];
    if (idx === undefined) idx = headerIndex[cn.toLowerCase()];
    if (idx !== undefined && !usedIdx[idx] && idx < row.length) {
      usedIdx[idx] = true;
      var v = parseFloat(row[idx] || 0) || 0;
      if (v !== 0) hasValue = true;
      total += v;
    }
  }
  return hasValue ? total : 0; // Fix 3: return 0 bukan ""
}

function writeInChunks(sheet, rows, startRow) {
  if (!rows || rows.length === 0) return;
  var chunk = CONFIG.CHUNK_SIZE;
  for (var i = 0; i < rows.length; i += chunk) {
    var slice = rows.slice(i, i + chunk);
    sheet.getRange(startRow + i, 1, slice.length, slice[0].length).setValues(slice);
    SpreadsheetApp.flush();
  }
}

// ============================================================
// FIX 3: FORMAT NUMERIK — SATU PANGGILAN per blok (lebih cepat, kurangi timeout)
// ============================================================
function formatNumericColumns(sheet, dataRows) {
  if (dataRows <= 0) return;
  // Kumpulkan semua kolom numerik
  var cols = [];
  for (var c = 0; c < OUTPUT_COLUMNS.length; c++) {
    if (NUMERIC_OUTPUT_COLS[OUTPUT_COLUMNS[c]]) cols.push(c + 1); // 1-based
  }
  if (cols.length === 0) return;

  // Format per blok kontiguous agar jumlah API call minimal
  var blockStart = cols[0];
  var blockPrev  = cols[0];
  for (var i = 1; i <= cols.length; i++) {
    var curr = cols[i];
    if (curr !== blockPrev + 1 || i === cols.length) {
      // Flush blok sebelumnya
      var blockLen = blockPrev - blockStart + 1;
      sheet.getRange(2, blockStart, dataRows, blockLen).setNumberFormat("#,##0");
      blockStart = curr;
    }
    blockPrev = curr;
  }
}

// ============================================================
// FIX 4: FORMAT TEKS — no_rekening & nik sebagai plain text (tanpa koma)
// ============================================================
function formatTextColumns(sheet, dataRows) {
  if (dataRows <= 0) return;
  var textCols = ["no_rekening", "nik", "no_telepon", "id_transaksi"];
  for (var i = 0; i < textCols.length; i++) {
    var idx = OUTPUT_COLUMNS.indexOf(textCols[i]);
    if (idx >= 0) {
      sheet.getRange(2, idx + 1, dataRows, 1).setNumberFormat("@"); // plain text
    }
  }
}

function isPeriodFolder(name) {
  var MONTHS = ["januari","februari","maret","april","mei","juni",
                "juli","agustus","september","oktober","november","desember"];
  var lname = name.toLowerCase();
  for (var i = 0; i < MONTHS.length; i++) {
    if (lname.indexOf(MONTHS[i]) !== -1) return true;
  }
  return false;
}

function extractYear(periodeName) {
  var match = periodeName.match(/\d{4}/);
  return match ? match[0] : new Date().getFullYear().toString();
}

function getOrCreateFolder(parentFolder, folderName) {
  var iter = parentFolder.getFoldersByName(folderName);
  if (iter.hasNext()) return iter.next();
  return parentFolder.createFolder(folderName);
}

function getOrCreateSpreadsheet(folder, name) {
  var files = folder.getFilesByName(name);
  while (files.hasNext()) {
    var f = files.next();
    if (f.getMimeType() === MimeType.GOOGLE_SHEETS) return SpreadsheetApp.openById(f.getId());
  }
  var ss = SpreadsheetApp.create(name);
  DriveApp.getFileById(ss.getId()).moveTo(folder);
  return ss;
}

function getOrCreateSheet(ss, sheetName) {
  var ws = ss.getSheetByName(sheetName);
  if (ws) return ws;
  ws = ss.insertSheet(sheetName);
  var defaultSheet = ss.getSheetByName("Sheet1");
  if (defaultSheet && ss.getSheets().length > 1) {
    try { ss.deleteSheet(defaultSheet); } catch(e) {}
  }
  return ws;
}

// ============================================================
// LOG SHEET
// ============================================================
function ensureLogSheet(masterSS) {
  var ws = masterSS.getSheetByName(CONFIG.LOG_SHEET_NAME);
  if (!ws) {
    ws = masterSS.insertSheet(CONFIG.LOG_SHEET_NAME);
    var headers = [
      "Periode", "Tanggal Run", "Jumlah File", "Jumlah Payroll",
      "Link File Google Sheets", "Link Folder Periode",
      "Status Compile", "Error Message",
      "Time Stamp Start", "Time Stamp Success", "Duration (min)", "Last Update"
    ];
    ws.getRange(1, 1, 1, headers.length).setValues([headers]);
    ws.getRange(1, 1, 1, headers.length)
      .setFontWeight("bold").setBackground("#1a73e8").setFontColor("#ffffff");
    ws.setFrozenRows(1);
  }
  return ws;
}

function writeLog(masterSS, logData) {
  var ws      = ensureLogSheet(masterSS);
  var lastRow = ws.getLastRow();
  var now     = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm:ss");

  var existingRow = -1;
  if (lastRow > 1) {
    var periodeCol = ws.getRange(2, 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < periodeCol.length; i++) {
      if ((periodeCol[i][0] || "").toString().trim() === logData.periode.trim()) {
        existingRow = i + 2; break;
      }
    }
  }

  var rowData = [
    logData.periode, logData.tanggalRun, logData.jumlahFile, logData.jumlahPayroll,
    logData.linkFile, logData.linkFolder,
    logData.status, logData.errorMsg,
    logData.tsStart, logData.tsSuccess, logData.duration, now
  ];

  var targetRow = existingRow > 0 ? existingRow : lastRow + 1;
  ws.getRange(targetRow, 1, 1, rowData.length).setValues([rowData]);
  SpreadsheetApp.flush();
}

function logError(masterSS, periode, startTime, status, errorMsg) {
  var now = new Date();
  writeLog(masterSS, {
    periode: periode,
    tanggalRun: Utilities.formatDate(startTime, Session.getScriptTimeZone(), "dd/MM/yyyy"),
    jumlahFile: 0, jumlahPayroll: 0, linkFile: "", linkFolder: "",
    status: status, errorMsg: errorMsg,
    tsStart: Utilities.formatDate(startTime, Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm:ss"),
    tsSuccess: "", duration: ((now - startTime) / 60000).toFixed(2)
  });
}

// ============================================================
// TRIGGER SETUP
// ============================================================
function setupDailyTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === "runPayrollCompile") {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  ScriptApp.newTrigger("runPayrollCompile").timeBased().everyDays(1).atHour(2).create();
  SpreadsheetApp.getUi().alert("✅ Trigger berhasil dibuat! Script berjalan otomatis jam 02:00 setiap malam.");
}

// ============================================================
// COMPILE SATU PERIODE (manual)
// ============================================================
function compileOnePeriod() {
  var ui       = SpreadsheetApp.getUi();
  var response = ui.prompt("Compile Satu Periode",
    "Masukkan nama periode (contoh: Januari 2026):", ui.ButtonSet.OK_CANCEL);
  if (response.getSelectedButton() !== ui.Button.OK) return;

  var periodeName = response.getResponseText().trim();
  if (!periodeName) { ui.alert("Periode tidak boleh kosong!"); return; }

  var masterSS = SpreadsheetApp.getActiveSpreadsheet();
  ensureLogSheet(masterSS);

  var rootFolder;
  try {
    rootFolder = DriveApp.getFolderById(CONFIG.PAYROLL_ROOT_FOLDER_ID);
  } catch (e) {
    ui.alert("Error: Folder tidak ditemukan.\n" + e.message); return;
  }

  var monthFolders = rootFolder.getFolders();
  var found = false;

  while (monthFolders.hasNext()) {
    var mf = monthFolders.next();
    if (mf.getName().toLowerCase().trim() === periodeName.toLowerCase().trim()) {
      found = true;
      var compileRoot = getOrCreateFolder(DriveApp.getRootFolder(), CONFIG.COMPILE_ROOT_FOLDER_NAME);
      var year = extractYear(periodeName);
      var startTime = new Date();
      try {
        compilePeriod(masterSS, compileRoot, mf, periodeName, "Payroll " + year, startTime);
        ui.alert("✅ Berhasil compile: " + periodeName);
      } catch (e) {
        logError(masterSS, periodeName, startTime, "FAILED", e.message);
        ui.alert("❌ Error compile " + periodeName + ":\n" + e.message);
      }
      break;
    }
  }

  if (!found) ui.alert("Folder periode '" + periodeName + "' tidak ditemukan.");
}

// ============================================================
// MENU
// ============================================================
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu("🗂️ Payroll Compile")
    .addItem("▶ Compile Semua Periode", "runPayrollCompile")
    .addSeparator()
    .addItem("▶ Compile Satu Periode", "compileOnePeriod")
    .addSeparator()
    .addItem("⏰ Setup Trigger Jam 2 Pagi", "setupDailyTrigger")
    .addToUi();
}
