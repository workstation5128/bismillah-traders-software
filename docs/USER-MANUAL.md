# Bismillah Traders POS - Istemal ki kitab (Roman Urdu)

## 1. Pehli dafa
1. Installer chalayen. Windows "protected your PC" kahe to **More info, Run anyway**.
2. **Create the owner account**: apna naam, username aur password rakhein (password kahin likh lein, recover nahi hota).
3. Settings mein dukaan ki detail aur receipt ka size (58mm, 80mm, A4) dekh lein.

## 2. Rozana ka kaam
- **Bill (F1):** product ka naam likhein, Enter, quantity likhein, Enter. Customer chunein ya naya banayen. Cash, Udhaar, Bank ya adhoori payment. **Ctrl+Enter** = save aur print. Galat bill ho to **Bills** mein *Cancel* karein (stock aur udhaar khud theek ho jate hain), phir naya bill banayen.
- **Customers (F3):** udhaar, payment lena, ledger, statement print. **Suppliers:** kitna dena hai, payment dena.
- **Products (F2):** kitne pack, ek pack mein kitni bottles, ek bottle ki qeemat. Stock ghat/barh jaye to *Adjust stock* (wajah likhni zaroori).
- **Purchases (F4):** maal kharidna. Ek bottle ki cost likhein. Maal wapas dena ho to *Return to supplier*.
- **Expenses:** rent, bijli, tankhwah waghera. **Bank and cash:** opening balance, jama, nikalna, transfer, bank charges (transfer income ya kharcha nahi ginta).
- **Vouchers:** har tarah ke vouchers ek jagah, kholkar print karein.
- **Daily sheet:** kisi bhi tareekh ka opening se closing cash, asli lenden se.

## 3. Mahine ke aakhir mein
**Monthly closing** mein mahina chunein, profit dekhein, *Close* karein. Band mahine mein nayi entry nahi ho sakti. Dobara kholne ke liye apna password aur wajah chahiye.
Profit ka hisaab: Gross Profit = Net Sales - Cost of Goods; Net Operating Profit = Gross Profit - Kharche. Customer se paise lena, supplier ko dena aur bank transfer na sales hain na kharcha.

## 4. Reports
**Reports** mein 16 reports hain. Har report ko *Excel*, *PDF* ya *Print* kar sakte hain.

## 5. Data ki hifazat (sab se zaroori)
- Data `C:\Users\<naam>\AppData\Roaming\Bismillah Traders POS\` mein hai. Software badalne ya hatane se nahi mitta.
- **Backup** screen: *Back up now*, khud-ba-khud backup (har kitne ghante, kitne rakhne), aur **extra folder**: USB ya *Google Drive for desktop* ka folder dein, har backup wahan bhi copy hoga.
- **Restore:** list mein se backup chunein, password aur lafz RESTORE likhein. Pehle aaj ke data ki safety copy banti hai, phir program restart hota hai.
- **JSON export/import:** saara data ek file mein.
- **Google Sheets:** Backup screen ke aakhir mein. Script copy karein, apni Sheet mein deploy karein, link aur secret code dein, *Save and test*. Internet na ho to data intezar karta hai aur baad mein khud chala jata hai. Data sirf computer se Sheet ki taraf jata hai.

## 6. Users
**Users** mein cashier banayen. **Cashier permissions** se tay karein cashier kya kar sakta hai. Cashier ko cost price kabhi nahi dikhti.

## 7. Masle ho to
Backup lein. Phir screenshot aur `%AppData%\Bismillah Traders POS\logs` ki file bhej dein.

## 8. Bill ke kuch items wapas (partial return)
Bills screen mein bill ke saamne **Return items** dabayen. Jitni units wapas hain unki tadad likhein, wajah likhein, phir **Save return**.
- Stock wapas shelf par aata hai (usi qeemat par jis par nikla tha).
- Customer ka udhaar utna kam hota hai. Walk-in customer ko cash wapas milta hai.
- Bill ki asal raqam aur rakam nahi badalti; wapsi alag record hoti hai (SR-0001).
- Jis bill ka koi item wapas ho chuka ho, woh poora cancel nahi ho sakta. Baqi items wapas kar sakte hain.


## Version 1.0.3: background operation and empty crates

Closing the POS window hides it in the Windows system tray instead of stopping the program. This allows automatic backups and the existing Google Sheets sync queue to continue. Right-click the tray icon to open POS, run sync now, or exit completely. The packaged Windows application registers to start at Windows sign-in. Sync checks run every five minutes while the tray process is active; data remains queued locally while the PC or internet is unavailable.

Empty-crate tracking has been removed from new bills and customer movement entry. Empty-bottle tracking remains available. Old crate movement records are retained for historical bills and audit integrity, but are no longer included in current customer balances.
