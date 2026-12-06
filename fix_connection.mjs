import fs from 'fs';

const files = [
  'src/app/account/layout.tsx',
  'src/app/account/page.tsx',
  'src/app/account/orders/page.tsx',
  'src/app/account/orders/[id]/page.tsx',
  'src/app/account/addresses/page.tsx',
  'src/app/account/profile/page.tsx',
  'src/app/login/page.tsx',
  'src/app/signup/page.tsx'
];

for (const file of files) {
  let content = fs.readFileSync('D:/Client/AlexImitation/' + file, 'utf8');

  if (!content.includes('import { connection } from \'next/server\';')) {
    content = 'import { connection } from \'next/server\';\n' + content;
  }

  content = content.replace(
    /const supabase = await createClient\(\);/g,
    'await connection();\n  const supabase = await createClient();'
  );

  fs.writeFileSync('D:/Client/AlexImitation/' + file, content);
}
