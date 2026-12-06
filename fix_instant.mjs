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

  if (!content.includes('export const instant = false;')) {
    content += '\nexport const instant = false;\n';
  }

  fs.writeFileSync('D:/Client/AlexImitation/' + file, content);
}
