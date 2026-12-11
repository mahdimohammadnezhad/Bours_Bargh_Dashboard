# انتشار نسخه‌ی ثابت داشبورد روی هاست cPanel

داشبورد کامل (بک‌اند، دیتابیس، WebSocket) روی هاست اشتراکی اجرا نمی‌شود. این مسیر یک **نسخه‌ی ثابت** از همان چهار صفحه (بازار، تحلیل‌ها، داده‌های تاریخی، وضعیت داده) روی هاست می‌گذارد که داده‌اش را این کامپیوتر به‌صورت دوره‌ای به‌روز می‌کند.

```
این کامپیوتر (VPN روشن)                         هاست cPanel
backend API  ──►  scripts/publish_static.py  ──FTP──►  public_html/dashboard/
                  static_site/data/*.json              index.html, style.css, app.js, data/
```

- `static_site/` - خود سایت: HTML/CSS/JS بدون هیچ کتابخانه‌ی بیرونی.
- `scripts/publish_static.py` - اگر بک‌اند روشن نباشد آن را روشن می‌کند، صبر می‌کند تا TSETMC و IEE یک بار داده بدهند، همه‌ی داده‌های صفحات را در `static_site/data/` می‌ریزد، با FTP آپلود می‌کند و بک‌اند را دوباره خاموش می‌کند.
- `scripts/publish_static.bat` - اجرای همان اسکریپت با پایتون بک‌اند.
- `scripts/schedule_publish_static.ps1` - ساختن کار زمان‌بندی‌شده‌ی ویندوز برای اجرای خودکار.

محدودیت‌ها: قیمت لحظه‌ای و دفتر سفارش همان چیزی است که در لحظه‌ی آخرین به‌روزرسانی ثبت شده؛ و داده فقط وقتی به‌روز می‌شود که این کامپیوتر روشن و VPN وصل باشد. زمان آخرین به‌روزرسانی بالای هر صفحه نوشته می‌شود.

## ۱. در cPanel

1. **پوشه یا زیردامنه:**
   - زیرپوشه: `File Manager` ← داخل `public_html` یک پوشه‌ی `dashboard` بسازید. آدرس: `https://yourdomain.ir/dashboard/`
   - یا زیردامنه: `Domains` (یا `Subdomains`) ← `dashboard.yourdomain.ir`. cPanel پوشه‌ی آن را می‌سازد (معمولاً `dashboard.yourdomain.ir` یا `public_html/dashboard`).
2. **حساب FTP جدا (پیشنهادی):** `FTP Accounts` ← `Create FTP Account`. در `Directory` همان پوشه‌ی بالا را بدهید تا این حساب فقط به همان پوشه دسترسی داشته باشد. نام کامل کاربر (مثل `dashboard@yourdomain.ir`) و آدرس سرور FTP را از `Configure FTP Client` بردارید.
3. **SSL:** در `SSL/TLS Status` مطمئن شوید دامنه/زیردامنه گواهی دارد (AutoSSL).

## ۲. روی این کامپیوتر

1. `scripts/publish_static.example.ini` را کنار خودش با نام `publish_static.ini` کپی کنید و `host`، `user`، `password` و `remote_dir` را پر کنید.
   - اگر `Directory` حساب FTP همان پوشه‌ی سایت است، `remote_dir = .` بگذارید.
   - این فایل در `.gitignore` است و commit نمی‌شود.
2. یک بار دستی اجرا کنید (VPN روشن):
   ```powershell
   scripts\publish_static.bat
   ```
   خروجی و خطاها در `scripts\publish_static.log` هم ثبت می‌شوند. سپس آدرس سایت را باز کنید.
3. اجرای خودکار هر ساعت:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\schedule_publish_static.ps1
   ```
   با `-EveryMinutes 30` فاصله را عوض کنید. حذف: `Unregister-ScheduledTask -TaskName "Free Power dashboard publish" -Confirm:$false`

## آزمایش محلی بدون آپلود

```powershell
scripts\publish_static.bat --no-upload
python -m http.server 8090 --directory static_site
```
سپس `http://localhost:8090` را باز کنید. (باز کردن مستقیم `index.html` از دیسک کار نمی‌کند، چون مرورگر اجازه‌ی خواندن فایل‌های `data/` را از `file://` نمی‌دهد.)

## اشکال‌یابی

| نشانه | علت محتمل |
|---|---|
| `publish_static.ini not found` | فایل تنظیمات ساخته نشده (مرحله‌ی ۲-۱). |
| `Not every source finished a cycle` در لاگ | VPN خاموش است یا منبع در دسترس نیست؛ داده‌ی قبلی ذخیره‌شده منتشر می‌شود. |
| خطای `530` / `Login incorrect` | نام کاربر FTP باید کامل باشد (`user@domain`). |
| خطای TLS / `SSL` | `use_tls = false` بگذارید (ارتباط رمزنگاری نمی‌شود). |
| صفحه باز می‌شود ولی «داده‌های داشبورد پیدا نشد» | `remote_dir` به پوشه‌ی دیگری اشاره می‌کند؛ پوشه‌ی `data` باید کنار `index.html` باشد. |
