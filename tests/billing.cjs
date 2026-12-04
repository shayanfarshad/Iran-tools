const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const source = ts.transpileModule(
  fs.readFileSync("src/features/billing/store.ts", "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } },
).outputText;
const config = {
  store: "bazaar",
  publicKey: "test-public-key",
  productId: "IranToolsPremium",
};
const constants = {
  appOwnership: "standalone",
  expoConfig: {
    extra: { billing: config },
    android: { package: "com.shayanfarshad.irantools" },
  },
};
let calls = [];
let purchases = [];
const sdk = {
  connect: async (key) => {
    calls.push(["connect", key]);
  },
  disconnect: async () => {
    calls.push(["disconnect"]);
  },
  purchaseProduct: async (sku) => {
    calls.push(["purchase", sku]);
  },
  getSubscribedProducts: async () => purchases,
  getSubscriptionSkuDetails: async () => [
    { sku: "IranToolsPremium", price: "100" },
  ],
  subscribeProduct: async () => {
    throw new Error("Unexpected subscription purchase");
  },
  queryPurchaseProduct: async () => ({
    allPurchases: purchases,
    allProducts: [{ sku: "IranToolsPremium", price: "100" }],
  }),
};
const moduleObject = { exports: {} };
new Function("module", "exports", "require", source)(
  moduleObject,
  moduleObject.exports,
  (name) =>
    name === "expo-constants"
      ? { __esModule: true, default: constants }
      : name === "react-native"
        ? { Platform: { OS: "android" } }
        : { __esModule: true, default: sdk },
);
const { runBilling, getBillingConfig } = moduleObject.exports;
(async () => {
  assert.equal((await runBilling(false)).owned, false);
  for (const store of ["bazaar", "myket"]) {
    config.store = store;
    purchases = [
      {
        productId: "IranToolsPremium",
        sku: "IranToolsPremium",
        packageName: "com.shayanfarshad.irantools",
        purchaseState: 0,
        purchaseToken: "test-token",
      },
    ];
    assert.equal((await runBilling(true)).owned, true);
    purchases[0].purchaseState = 1;
    assert.equal((await runBilling(false)).owned, false);
    purchases[0].purchaseState = 0;
    purchases[0].packageName = "other.app";
    assert.equal((await runBilling(false)).owned, false);
    purchases[0].packageName = "com.shayanfarshad.irantools";
    purchases[0].productId = purchases[0].sku = "wrong-product";
    assert.equal((await runBilling(false)).owned, false);
  }
  assert.equal(
    calls.filter((call) => call[0] === "connect").length,
    calls.filter((call) => call[0] === "disconnect").length,
  );
  config.store = "bazaar";
  const receipt = {
    productId: config.productId,
    packageName: constants.expoConfig.android.package,
    purchaseState: 0,
    purchaseToken: "verified-token",
  };
  let purchaseCount = 0;
  purchases = [];
  sdk.subscribeProduct = async () => {
    purchaseCount++;
    return receipt;
  };
  assert.equal(
    (await runBilling(true)).owned,
    true,
    "A successful receipt activates premium even before inventory refreshes",
  );
  assert.equal(purchaseCount, 1);
  purchases = [receipt];
  assert.equal((await runBilling(true)).owned, true);
  assert.equal(
    purchaseCount,
    1,
    "An active subscription must not be bought again",
  );
  purchases = [];
  sdk.subscribeProduct = async () => ({
    ...receipt,
    productId: "wrong-product",
  });
  await assert.rejects(runBilling(true), /billing-invalid-receipt/);
  sdk.subscribeProduct = async () => {
    throw new Error("purchase canceled");
  };
  await assert.rejects(runBilling(true), /purchase canceled/);
  assert.equal(
    (await runBilling(false)).owned,
    false,
    "Cancellation releases the operation lock",
  );
  purchases = [receipt];
  sdk.getSubscriptionSkuDetails = async () => {
    throw new Error("offline");
  };
  assert.deepEqual(
    await runBilling(false),
    { owned: true, price: null, trialPrice: null, isTrial: false },
    "Price lookup failure must not revoke verified ownership",
  );
  purchases = [];
  assert.equal(
    (await runBilling(false)).owned,
    false,
    "An expired subscription no longer returned by Bazaar must revoke access",
  );

  config.trialProductId = "trial_subscription";
  const trialReceipt = { ...receipt, productId: config.trialProductId };
  purchases = [trialReceipt];
  assert.equal(
    (await runBilling(false)).owned,
    true,
    "Restore trial grants full premium access",
  );
  assert.equal((await runBilling(false)).isTrial, true);
  purchases = [trialReceipt, receipt];
  assert.equal(
    (await runBilling(false)).isTrial,
    false,
    "Paid access takes precedence",
  );
  purchases = [];
  sdk.subscribeProduct = async (sku) => {
    assert.equal(sku, "trial_subscription");
    return trialReceipt;
  };
  assert.equal(
    (await runBilling(true, "trial")).owned,
    true,
    "Starting a trial uses its own SKU",
  );
  sdk.subscribeProduct = async () => receipt;
  await assert.rejects(
    runBilling(true, "trial"),
    /billing-invalid-receipt/,
    "A different SKU cannot satisfy trial checkout",
  );
  purchases = [trialReceipt];
  sdk.subscribeProduct = async (sku) => {
    assert.equal(sku, config.productId);
    return receipt;
  };
  assert.equal(
    (await runBilling(true)).isTrial,
    false,
    "Trial users can upgrade to paid access",
  );
  for (const invalid of [
    { ...trialReceipt, packageName: "other.app" },
    { ...trialReceipt, purchaseState: 1 },
    { ...trialReceipt, purchaseToken: "" },
  ]) {
    purchases = [invalid];
    assert.equal(
      (await runBilling(false)).owned,
      false,
      "Invalid trial receipts do not grant access",
    );
  }
  purchases = [];
  assert.equal(
    (await runBilling(false)).owned,
    false,
    "Expired trial revokes premium access",
  );
  sdk.getSubscriptionSkuDetails = async (skus) =>
    skus.map((sku) => ({ sku, price: sku === config.productId ? "100" : "0" }));
  const prices = await runBilling(false);
  assert.equal(prices.price, "100");
  assert.equal(prices.trialPrice, "0");
  sdk.subscribeProduct = async () => {
    throw new Error("purchase canceled");
  };
  await assert.rejects(runBilling(true, "trial"), /purchase canceled/);
  assert.equal((await runBilling(false)).owned, false);
  config.store = "myket";
  purchases = [trialReceipt];
  assert.equal(
    (await runBilling(false)).owned,
    false,
    "Bazaar trial must not unlock Myket",
  );
  await assert.rejects(runBilling(true, "trial"), /billing-trial-unconfigured/);
  config.store = "bazaar";
  delete config.trialProductId;
  await assert.rejects(runBilling(true, "trial"), /billing-trial-unconfigured/);

  config.publicKey = "";
  assert.equal(getBillingConfig(), null);
  await assert.rejects(runBilling(true));
  config.publicKey = "test-public-key";
  constants.appOwnership = "expo";
  assert.equal(getBillingConfig(), null);
  console.log(
    "Billing adapter mocked validation passed (not a native store test).",
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
