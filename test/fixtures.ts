// PUBLIC TEST PHRASE ONLY. Never put a real seed in this repository.
export const TEST_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

// Reference values computed with Python (hashlib PBKDF2 + bip_utils 2.14.1), an implementation
// independent from the JS libraries used by the app. BTC/ETH/BIP32 also match the published specs.
export const REF = {
  seed: '5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4',
  seedTrezor:
    'c55257c360c07c72029aebc1b53c05ed0362ada38ead3e3e9efa3708e53495531f09a6987599d18264c1e1c92f2cf141630c7a3c4ab7c81b2f001698e7463b04',
  bip32v1m:
    'xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi',
  bip32v1m0h:
    'xprv9uHRZZhk6KAJC1avXpDAp4MDc3sQKNxDiPvvkX8Br5ngLNv1TxvUxt4cV1rGL5hj6KCesnDYUhd7oWgT11eZG7XnxHrnYeSvkzY7d2bhkJ7',
  btc: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', // BIP-84 spec example
  btcTestnet: 'tb1q6rz28mcfaxtmd6v789l9rrlrusdprr9pqcpvkl',
  evm: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
  tonPriv: 'b477ef5ed17fb8a2b8faddd7a9835a227243a82c70b190c7af4896155aa7df9f',
  tonPub: '7952e94118f34607c75e23258dd9220d66ccac5a3ee074125c25068e8107bfbf',
  kaspaPriv: '24cd8d2875e8e17e4f88fbc554834a89b7b3e0c6f9d84fae36883604359ba440',
  kaspaXOnly: '1bacea84ca721c95d67ecace19bc499a77c03726bc8739af637bcd89abaaf058',
  btc1: 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g', // receive index 1
  dash0: 'XoJA8qE3N2Y3jMLEtZ3vcN42qseZ8LvFf5',
  dash1: 'XbctnEsgWTn5j1co3emZynemxSFPqkLRKZ',
  dashTestnet0: 'yRd4FhXfVGHXpsuZXPNkMrfD9GVj46pnjt',
  tron: 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH',
  tronPriv: 'b5a4cea271ff424d7c31dc12a3e43e401df7a40d7412a15750f3f0b6b5449a28',
  kaspaPriv1: '03c8757528d03aeaa7af44bb90deed1a8aa4263b257f0499c3b12270a7dbe7d1',
  // From the OKX js-wallet-sdk Kaspa implementation (independent of this code).
  kaspa: 'kaspa:qqd6e65yefepe9wk0m9vuxdufxd80sphy67gwwd0vdaumzdt4tc9s3qt0lqeh',
  kaspa1: 'kaspa:qp6r0d88yj4fazlj057wc35245jfgs87n9jn6nahfg223996dfukvgpgq6pcp',
};
