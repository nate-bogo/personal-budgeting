export function seedCategories(db) {
  const cats = [
    { name: 'income',       type: 'income'   },
    { name: 'housing',      type: 'expense'  },
    { name: 'utilities',    type: 'expense'  },
    { name: 'groceries',    type: 'expense'  },
    { name: 'dining',       type: 'expense'  },
    { name: 'transport',    type: 'expense'  },
    { name: 'subscriptions',type: 'expense'  },
    { name: 'health',       type: 'expense'  },
    { name: 'debt-payment', type: 'expense'  },
    { name: 'shopping',     type: 'expense'  },
    { name: 'discretionary',type: 'expense'  },
    { name: 'transfer',     type: 'transfer' },
  ];

  const insertCat = db.prepare(
    `INSERT INTO categories (name, type) VALUES (?, ?) ON CONFLICT(name) DO NOTHING`
  );
  for (const c of cats) insertCat.run(c.name, c.type);

  const seedAlreadyDone = db.prepare(
    `SELECT COUNT(*) as n FROM categorization_rules WHERE source='seed'`
  ).get().n > 0;
  if (seedAlreadyDone) return;

  const catId = (name) => db.prepare('SELECT id FROM categories WHERE name=?').get(name)?.id;

  // [priority, method, matchValue, categoryName]
  const RULES = [
    // 50 — transfer/payment patterns beat everything else
    [50, 'description',       'AUTOPAY',             'transfer'],
    [50, 'description',       'PAYMENT THANK YOU',   'transfer'],
    [50, 'description',       'CREDIT CARD PAYMENT', 'transfer'],
    [50, 'description',       'ONLINE TRANSFER',     'transfer'],
    [50, 'description',       'ACCOUNT TRANSFER',    'transfer'],
    [50, 'merchant-contains', 'ZELLE',               'transfer'],
    [50, 'merchant-contains', 'VENMO',               'transfer'],

    // 80 — food delivery before generic UBER
    [80, 'merchant-contains', 'UBEREATS',  'dining'],
    [80, 'merchant-contains', 'DOORDASH',  'dining'],
    [80, 'merchant-contains', 'GRUBHUB',   'dining'],

    // 100 — general
    [100, 'description',       'DIRECT DEPOSIT', 'income'],
    [100, 'description',       'PAYROLL',        'income'],
    [100, 'merchant-contains', 'PAYROLL',        'income'],

    [100, 'merchant-contains', 'RENT',     'housing'],
    [100, 'merchant-contains', 'MORTGAGE', 'housing'],

    [100, 'merchant-contains', 'ELECTRIC', 'utilities'],
    [100, 'merchant-contains', 'COMCAST',  'utilities'],
    [100, 'merchant-contains', 'XFINITY',  'utilities'],
    [100, 'merchant-contains', 'VERIZON',  'utilities'],
    [100, 'merchant-contains', 'AT&T',     'utilities'],

    [100, 'merchant-contains', 'WHOLE FOODS', 'groceries'],
    [100, 'merchant-contains', 'TRADER JOE',  'groceries'],
    [100, 'merchant-contains', 'SAFEWAY',     'groceries'],
    [100, 'merchant-contains', 'KROGER',      'groceries'],
    [100, 'merchant-contains', 'PUBLIX',      'groceries'],
    [100, 'merchant-contains', 'COSTCO',      'groceries'],
    [100, 'merchant-contains', 'WALMART',     'groceries'],

    [100, 'merchant-contains', 'STARBUCKS',   'dining'],
    [100, 'merchant-contains', 'BLUE BOTTLE', 'dining'],
    [100, 'merchant-contains', 'MCDONALD',    'dining'],
    [100, 'merchant-contains', 'CHIPOTLE',    'dining'],
    [100, 'merchant-contains', 'DUNKIN',      'dining'],

    [100, 'merchant-contains', 'SHELL',   'transport'],
    [100, 'merchant-contains', 'EXXON',   'transport'],
    [100, 'merchant-contains', 'CHEVRON', 'transport'],
    [100, 'merchant-contains', 'UBER',    'transport'],
    [100, 'merchant-contains', 'LYFT',    'transport'],
    [100, 'merchant-contains', 'PARKING', 'transport'],
    [100, 'merchant-contains', 'METRO',   'transport'],

    [100, 'merchant-contains', 'NETFLIX',      'subscriptions'],
    [100, 'merchant-contains', 'SPOTIFY',      'subscriptions'],
    [100, 'merchant-contains', 'AMAZON PRIME', 'subscriptions'],
    [100, 'merchant-contains', 'HULU',         'subscriptions'],
    [100, 'merchant-contains', 'DISNEY',       'subscriptions'],

    [100, 'merchant-contains', 'CVS',      'health'],
    [100, 'merchant-contains', 'WALGREEN', 'health'],
    [100, 'merchant-contains', 'PHARMACY', 'health'],

    [100, 'merchant-contains', 'AMAZON',   'shopping'],
    [100, 'merchant-contains', 'BEST BUY', 'shopping'],
    [100, 'merchant-contains', 'TARGET',   'shopping'],
  ];

  const insertRule = db.prepare(`
    INSERT INTO categorization_rules (priority, method, matchValue, targetCategoryId, source)
    VALUES (?, ?, ?, ?, 'seed')
  `);

  for (const [priority, method, matchValue, catName] of RULES) {
    const id = catId(catName);
    if (id) insertRule.run(priority, method, matchValue, id);
  }
}
