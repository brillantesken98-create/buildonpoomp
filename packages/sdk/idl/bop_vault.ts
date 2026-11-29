/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/bop_vault.json`.
 */
export type BopVault = {
  "address": "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW",
  "metadata": {
    "name": "bopVault",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "buildonpump.fun creator-fee vault: enforces a coin's fee split on top of pump.fun"
  },
  "instructions": [
    {
      "name": "abandonSamples",
      "docs": [
        "Guardian at any time; rewards authority after one extra period."
      ],
      "discriminator": [
        188,
        123,
        133,
        184,
        36,
        213,
        47,
        104
      ],
      "accounts": [
        {
          "name": "signer",
          "docs": [
            "The guardian, or the rewards authority after the grace."
          ],
          "signer": true
        },
        {
          "name": "platform",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "acceptAdmin",
      "discriminator": [
        112,
        42,
        45,
        90,
        116,
        181,
        13,
        170
      ],
      "accounts": [
        {
          "name": "pendingAdmin",
          "signer": true,
          "relations": [
            "platform"
          ]
        },
        {
          "name": "platform",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "activate",
      "docs": [
        "Binds the vault to the coin pump.fun actually created (V2 spec 5.2).",
        "The curve's seed must be inside [min_seed, max_seed]. Permissionless",
        "for SOL and USDC coins; on a custom pair the vault authority must sign",
        "(the range is its protection against a manipulated seed). Refused on a",
        "vault with dev-token milestones (it binds through dev_buy)."
      ],
      "discriminator": [
        194,
        203,
        35,
        100,
        151,
        55,
        170,
        82
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "mint"
        },
        {
          "name": "bondingCurve",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "quoteMint"
        },
        {
          "name": "quoteBondingCurve",
          "optional": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.quote_mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "authority",
          "docs": [
            "Custom pairs (quote kinds 2 and 3) only: the vault authority must sign,",
            "because the seed range it passes is its own protection."
          ],
          "signer": true,
          "optional": true
        }
      ],
      "args": [
        {
          "name": "minSeed",
          "type": "u64"
        },
        {
          "name": "maxSeed",
          "type": "u64"
        }
      ]
    },
    {
      "name": "applyRewardsAuthority",
      "discriminator": [
        142,
        210,
        94,
        47,
        250,
        158,
        59,
        62
      ],
      "accounts": [
        {
          "name": "platform",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "burnStalledDevTokens",
      "docs": [
        "Permissionless, same rule: a fired dev tranche nobody shared out burns."
      ],
      "discriminator": [
        255,
        2,
        84,
        222,
        171,
        241,
        138,
        128
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          },
          "relations": [
            "milestones"
          ]
        },
        {
          "name": "milestones",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  105,
                  108,
                  101,
                  115,
                  116,
                  111,
                  110,
                  101,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "mint",
          "writable": true
        },
        {
          "name": "devLockTokenAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  118,
                  95,
                  108,
                  111,
                  99,
                  107
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        }
      ],
      "args": [
        {
          "name": "milestoneIndex",
          "type": "u8"
        }
      ]
    },
    {
      "name": "buybackAndBurn",
      "docs": [
        "Permissionless crank: buys the coin on its bonding curve with the",
        "buyback bucket and burns what was bought. Bounds: bucket, per-call",
        "maximum, impact cap (shrinks with the creator share in force), never",
        "completes the curve, fill rule, interval, fee-aware min-out floor."
      ],
      "discriminator": [
        121,
        156,
        154,
        165,
        194,
        86,
        180,
        130
      ],
      "accounts": [
        {
          "name": "cranker",
          "docs": [
            "Pays for the inbox token account if it does not exist yet."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "mint",
          "writable": true
        },
        {
          "name": "inboxTokenAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "account",
                "path": "inbox"
              },
              {
                "kind": "account",
                "path": "tokenProgram"
              },
              {
                "kind": "account",
                "path": "mint"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                140,
                151,
                37,
                143,
                78,
                36,
                137,
                241,
                187,
                61,
                16,
                41,
                20,
                142,
                13,
                131,
                11,
                90,
                19,
                153,
                218,
                255,
                16,
                132,
                4,
                142,
                123,
                216,
                219,
                233,
                248,
                89
              ]
            }
          }
        },
        {
          "name": "pumpGlobal"
        },
        {
          "name": "quoteMint"
        },
        {
          "name": "bondingCurve",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "associatedBaseBondingCurve",
          "writable": true
        },
        {
          "name": "associatedQuoteBondingCurve",
          "writable": true
        },
        {
          "name": "inboxQuoteAccount",
          "writable": true
        },
        {
          "name": "userVolumeAccumulator",
          "writable": true
        },
        {
          "name": "pumpFeeConfig"
        },
        {
          "name": "pumpFeeProgram",
          "address": "pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ"
        },
        {
          "name": "buybackFeeRecipient",
          "docs": [
            "account (token quote); pump.fun checks it."
          ],
          "writable": true
        },
        {
          "name": "pumpEventAuthority"
        },
        {
          "name": "pumpProgram",
          "address": "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"
        },
        {
          "name": "tokenProgram",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        },
        {
          "name": "quoteTokenProgram"
        },
        {
          "name": "associatedTokenProgram",
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "spend",
          "type": "u64"
        },
        {
          "name": "minTokensOut",
          "type": "u64"
        }
      ]
    },
    {
      "name": "buybackAndBurnAmm",
      "docs": [
        "The buyback for a graduated coin, on its canonical PumpSwap pool."
      ],
      "discriminator": [
        31,
        183,
        165,
        111,
        14,
        222,
        108,
        76
      ],
      "accounts": [
        {
          "name": "cranker",
          "docs": [
            "Pays for the inbox token account if it does not exist yet."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "mint",
          "writable": true
        },
        {
          "name": "inboxTokenAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "account",
                "path": "inbox"
              },
              {
                "kind": "account",
                "path": "tokenProgram"
              },
              {
                "kind": "account",
                "path": "mint"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                140,
                151,
                37,
                143,
                78,
                36,
                137,
                241,
                187,
                61,
                16,
                41,
                20,
                142,
                13,
                131,
                11,
                90,
                19,
                153,
                218,
                255,
                16,
                132,
                4,
                142,
                123,
                216,
                219,
                233,
                248,
                89
              ]
            }
          }
        },
        {
          "name": "inboxQuoteAccount",
          "docs": [
            "SOL coin: wrapped SOL, created and closed inside the instruction.",
            "Token quote: the account that holds the buckets."
          ],
          "writable": true
        },
        {
          "name": "quoteMint"
        },
        {
          "name": "pool",
          "writable": true
        },
        {
          "name": "poolBaseTokenAccount",
          "writable": true
        },
        {
          "name": "poolQuoteTokenAccount",
          "writable": true
        },
        {
          "name": "ammGlobalConfig"
        },
        {
          "name": "userVolumeAccumulator",
          "writable": true
        },
        {
          "name": "ammFeeConfig"
        },
        {
          "name": "pumpFeeProgram",
          "address": "pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ"
        },
        {
          "name": "buybackFeeRecipient",
          "writable": true
        },
        {
          "name": "ammEventAuthority"
        },
        {
          "name": "ammProgram",
          "address": "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA"
        },
        {
          "name": "tokenProgram",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        },
        {
          "name": "quoteTokenProgram"
        },
        {
          "name": "associatedTokenProgram",
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "spend",
          "type": "u64"
        },
        {
          "name": "minTokensOut",
          "type": "u64"
        }
      ]
    },
    {
      "name": "cancelDevBuy",
      "docs": [
        "Vault authority only: take the deposit back instead of buying. Refused",
        "on a vault with dev-token milestones."
      ],
      "discriminator": [
        201,
        120,
        93,
        68,
        241,
        122,
        75,
        221
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true,
          "relations": [
            "vault"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        },
        {
          "name": "inboxQuoteAccount",
          "writable": true,
          "optional": true
        },
        {
          "name": "authorityQuoteAccount",
          "writable": true,
          "optional": true
        },
        {
          "name": "quoteMint",
          "optional": true
        },
        {
          "name": "quoteTokenProgram",
          "optional": true
        }
      ],
      "args": []
    },
    {
      "name": "cancelDevEpoch",
      "docs": [
        "Guardian only: unclaimed dev tokens go back to the pending pool."
      ],
      "discriminator": [
        101,
        72,
        72,
        221,
        27,
        22,
        159,
        210
      ],
      "accounts": [
        {
          "name": "guardian",
          "signer": true,
          "relations": [
            "platform"
          ]
        },
        {
          "name": "platform",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          },
          "relations": [
            "milestones",
            "epoch"
          ]
        },
        {
          "name": "milestones",
          "docs": [
            "The cancelled tokens return to the pending amount of the epoch's milestone."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  105,
                  108,
                  101,
                  115,
                  116,
                  111,
                  110,
                  101,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "epoch",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  118,
                  95,
                  101,
                  112,
                  111,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "vault"
              },
              {
                "kind": "account",
                "path": "epoch.epoch_id",
                "account": "rewardEpoch"
              }
            ]
          }
        },
        {
          "name": "payer",
          "writable": true,
          "relations": [
            "epoch"
          ]
        }
      ],
      "args": []
    },
    {
      "name": "cancelRewardsEpoch",
      "discriminator": [
        74,
        148,
        115,
        191,
        209,
        57,
        157,
        103
      ],
      "accounts": [
        {
          "name": "guardian",
          "signer": true,
          "relations": [
            "platform"
          ]
        },
        {
          "name": "platform",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          },
          "relations": [
            "epoch"
          ]
        },
        {
          "name": "epoch",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  112,
                  111,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "vault"
              },
              {
                "kind": "account",
                "path": "epoch.epoch_id",
                "account": "rewardEpoch"
              }
            ]
          }
        },
        {
          "name": "payer",
          "writable": true,
          "relations": [
            "epoch"
          ]
        }
      ],
      "args": []
    },
    {
      "name": "checkBinding",
      "docs": [
        "Permissionless. Marks the vault detached when pump.fun no longer pays",
        "the coin's creator fees to the inbox: on the bonding curve, or (after",
        "graduation, when the canonical pool is passed) on the PumpSwap pool."
      ],
      "discriminator": [
        35,
        106,
        217,
        134,
        20,
        39,
        252,
        236
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "bondingCurve",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "pool",
          "docs": [
            "checked in the handler), so a takeover made on the pool is seen too."
          ],
          "optional": true
        }
      ],
      "args": []
    },
    {
      "name": "claimDevTokens",
      "discriminator": [
        101,
        76,
        97,
        16,
        246,
        132,
        234,
        21
      ],
      "accounts": [
        {
          "name": "payer",
          "docs": [
            "Pays for the holder's token account only when `create_if_missing`."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          },
          "relations": [
            "epoch"
          ]
        },
        {
          "name": "inbox",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "mint"
        },
        {
          "name": "devLockTokenAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  118,
                  95,
                  108,
                  111,
                  99,
                  107
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "epoch",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  118,
                  95,
                  101,
                  112,
                  111,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "vault"
              },
              {
                "kind": "account",
                "path": "epoch.epoch_id",
                "account": "rewardEpoch"
              }
            ]
          }
        },
        {
          "name": "holder"
        },
        {
          "name": "holderTokenAccount",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        },
        {
          "name": "associatedTokenProgram",
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "index",
          "type": "u32"
        },
        {
          "name": "amount",
          "type": "u64"
        },
        {
          "name": "proof",
          "type": {
            "vec": {
              "array": [
                "u8",
                32
              ]
            }
          }
        },
        {
          "name": "createIfMissing",
          "type": "bool"
        }
      ]
    },
    {
      "name": "claimHeldShare",
      "docs": [
        "The claim key only, once: points the slot at a real wallet."
      ],
      "discriminator": [
        92,
        172,
        249,
        15,
        8,
        128,
        200,
        21
      ],
      "accounts": [
        {
          "name": "claimKey",
          "signer": true
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "heldShare",
          "writable": true
        },
        {
          "name": "newWallet",
          "docs": [
            "claim key signs, so the transaction cannot be re-pointed in flight."
          ]
        }
      ],
      "args": [
        {
          "name": "slot",
          "type": "u8"
        }
      ]
    },
    {
      "name": "claimReward",
      "docs": [
        "Permissionless, SOL coins: the lamports always go to the holder named",
        "in the leaf."
      ],
      "discriminator": [
        149,
        95,
        181,
        242,
        94,
        90,
        158,
        162
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          },
          "relations": [
            "epoch"
          ]
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "epoch",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  112,
                  111,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "vault"
              },
              {
                "kind": "account",
                "path": "epoch.epoch_id",
                "account": "rewardEpoch"
              }
            ]
          }
        },
        {
          "name": "holder",
          "writable": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "index",
          "type": "u32"
        },
        {
          "name": "amount",
          "type": "u64"
        },
        {
          "name": "proof",
          "type": {
            "vec": {
              "array": [
                "u8",
                32
              ]
            }
          }
        }
      ]
    },
    {
      "name": "claimRewardToken",
      "docs": [
        "Permissionless, token quotes: paid into the holder's associated token",
        "account, which is created at the payer's cost only if asked."
      ],
      "discriminator": [
        176,
        116,
        134,
        32,
        198,
        128,
        53,
        38
      ],
      "accounts": [
        {
          "name": "payer",
          "docs": [
            "Pays for the holder's token account only when `create_if_missing`."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          },
          "relations": [
            "epoch"
          ]
        },
        {
          "name": "inbox",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inboxQuoteAccount",
          "writable": true
        },
        {
          "name": "quoteMint"
        },
        {
          "name": "epoch",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  112,
                  111,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "vault"
              },
              {
                "kind": "account",
                "path": "epoch.epoch_id",
                "account": "rewardEpoch"
              }
            ]
          }
        },
        {
          "name": "holder"
        },
        {
          "name": "holderTokenAccount",
          "writable": true
        },
        {
          "name": "quoteTokenProgram"
        },
        {
          "name": "associatedTokenProgram",
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "index",
          "type": "u32"
        },
        {
          "name": "amount",
          "type": "u64"
        },
        {
          "name": "proof",
          "type": {
            "vec": {
              "array": [
                "u8",
                32
              ]
            }
          }
        },
        {
          "name": "createIfMissing",
          "type": "bool"
        }
      ]
    },
    {
      "name": "closeHeldShare",
      "docs": [
        "The payer takes the rent back from a share nobody is using."
      ],
      "discriminator": [
        188,
        62,
        128,
        251,
        226,
        219,
        215,
        76
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true,
          "relations": [
            "heldShare"
          ]
        },
        {
          "name": "vault",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "held_share.mint",
                "account": "heldShare"
              }
            ]
          }
        },
        {
          "name": "heldShare",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "slot",
          "type": "u8"
        }
      ]
    },
    {
      "name": "closeUnboundVault",
      "docs": [
        "Vault authority only, for a vault that is not active and cannot be",
        "activated. Returns what the launcher put in (rent reserve, deposit,",
        "rent prepayment) and closes the milestones account. Once pump.fun has",
        "created the coin nothing else leaves the inbox: creator fees that",
        "reached it stay there. On a pump.fun-coin pair the quote coin's curve",
        "account is mandatory."
      ],
      "discriminator": [
        244,
        202,
        133,
        71,
        78,
        20,
        107,
        98
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true,
          "relations": [
            "vault"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "mint"
        },
        {
          "name": "bondingCurve",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "quoteMint"
        },
        {
          "name": "quoteBondingCurve",
          "optional": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.quote_mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "milestones",
          "docs": [
            "Required when the vault has a milestone table; closed with the vault."
          ],
          "writable": true,
          "optional": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  105,
                  108,
                  101,
                  115,
                  116,
                  111,
                  110,
                  101,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inboxQuoteAccount",
          "writable": true,
          "optional": true
        },
        {
          "name": "authorityQuoteAccount",
          "writable": true,
          "optional": true
        },
        {
          "name": "quoteTokenProgram",
          "optional": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "collect",
      "docs": [
        "Permissionless. pump.fun `sweep_creator_fee` + `collect_creator_fee_v2`",
        "for the inbox (skipped when pump.fun has redirected the coin's creator",
        "fees), then books everything new. The first collect that sees the curve",
        "complete books under the bonding split and sets the graduation latch."
      ],
      "discriminator": [
        208,
        47,
        194,
        155,
        17,
        98,
        82,
        236
      ],
      "accounts": [
        {
          "name": "cranker",
          "docs": [
            "Pays pump.fun's small rent top-ups, if any."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "mint"
        },
        {
          "name": "pumpGlobal"
        },
        {
          "name": "quoteMint"
        },
        {
          "name": "quoteTokenProgram"
        },
        {
          "name": "associatedTokenProgram",
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        },
        {
          "name": "bondingCurve",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "associatedQuoteBondingCurve",
          "writable": true
        },
        {
          "name": "creatorVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  114,
                  101,
                  97,
                  116,
                  111,
                  114,
                  45,
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "inbox"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "creatorVaultQuoteAccount",
          "writable": true
        },
        {
          "name": "inboxQuoteAccount",
          "docs": [
            "handler, it holds the buckets. SOL coin: unused, pump.fun checks it."
          ],
          "writable": true
        },
        {
          "name": "pumpEventAuthority"
        },
        {
          "name": "pumpProgram",
          "address": "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"
        }
      ],
      "args": []
    },
    {
      "name": "collectAmm",
      "docs": [
        "Permissionless, after the latch: PumpSwap `sweep_creator_fee` +",
        "`transfer_creator_fees_to_pump_v2` + pump.fun `collect_creator_fee_v2`,",
        "then books under the graduated split."
      ],
      "discriminator": [
        108,
        26,
        9,
        54,
        84,
        211,
        61,
        64
      ],
      "accounts": [
        {
          "name": "cranker",
          "docs": [
            "Pays PumpSwap's / pump.fun's small rent top-ups, if any."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "quoteMint"
        },
        {
          "name": "pool",
          "writable": true
        },
        {
          "name": "poolQuoteTokenAccount",
          "writable": true
        },
        {
          "name": "ammGlobalConfig"
        },
        {
          "name": "coinCreatorVaultAuthority",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  114,
                  101,
                  97,
                  116,
                  111,
                  114,
                  95,
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "inbox"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                12,
                20,
                222,
                252,
                130,
                94,
                198,
                118,
                148,
                37,
                8,
                24,
                187,
                101,
                64,
                101,
                244,
                41,
                141,
                49,
                86,
                213,
                113,
                180,
                212,
                248,
                9,
                12,
                24,
                233,
                168,
                99
              ]
            }
          }
        },
        {
          "name": "coinCreatorVaultAta",
          "writable": true
        },
        {
          "name": "creatorVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  114,
                  101,
                  97,
                  116,
                  111,
                  114,
                  45,
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "inbox"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "creatorVaultQuoteAccount",
          "writable": true
        },
        {
          "name": "inboxQuoteAccount",
          "writable": true
        },
        {
          "name": "ammEventAuthority"
        },
        {
          "name": "ammProgram",
          "address": "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA"
        },
        {
          "name": "pumpEventAuthority"
        },
        {
          "name": "pumpProgram",
          "address": "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"
        },
        {
          "name": "quoteTokenProgram"
        },
        {
          "name": "associatedTokenProgram",
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "commitSamples",
      "discriminator": [
        128,
        247,
        93,
        13,
        100,
        184,
        186,
        250
      ],
      "accounts": [
        {
          "name": "rewardsAuthority",
          "signer": true,
          "relations": [
            "platform"
          ]
        },
        {
          "name": "platform",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "commitment",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "periodSlots",
          "type": "u64"
        }
      ]
    },
    {
      "name": "commitTrial",
      "docs": [
        "Vault authority only, in the window after the hold ends: the held share",
        "is credited to the team. Does not lock the rules."
      ],
      "discriminator": [
        237,
        188,
        150,
        170,
        16,
        117,
        59,
        77
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "vault"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "devBuy",
      "docs": [
        "Vault authority only, once. Spends the deposit on the curve with the",
        "inbox as buyer and locks the tokens. Binds the vault if it is not",
        "bound; on a vault with dev-token milestones it must be the first trade",
        "on the curve."
      ],
      "discriminator": [
        204,
        237,
        9,
        67,
        164,
        234,
        146,
        78
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true,
          "relations": [
            "vault"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "mint"
        },
        {
          "name": "inboxTokenAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "account",
                "path": "inbox"
              },
              {
                "kind": "account",
                "path": "tokenProgram"
              },
              {
                "kind": "account",
                "path": "mint"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                140,
                151,
                37,
                143,
                78,
                36,
                137,
                241,
                187,
                61,
                16,
                41,
                20,
                142,
                13,
                131,
                11,
                90,
                19,
                153,
                218,
                255,
                16,
                132,
                4,
                142,
                123,
                216,
                219,
                233,
                248,
                89
              ]
            }
          }
        },
        {
          "name": "devLockTokenAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  118,
                  95,
                  108,
                  111,
                  99,
                  107
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "pumpGlobal"
        },
        {
          "name": "quoteMint"
        },
        {
          "name": "bondingCurve",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "associatedBaseBondingCurve",
          "writable": true
        },
        {
          "name": "associatedQuoteBondingCurve",
          "writable": true
        },
        {
          "name": "inboxQuoteAccount",
          "writable": true
        },
        {
          "name": "userVolumeAccumulator",
          "writable": true
        },
        {
          "name": "pumpFeeConfig"
        },
        {
          "name": "buybackFeeRecipient",
          "writable": true
        },
        {
          "name": "pumpEventAuthority"
        },
        {
          "name": "pumpProgram",
          "address": "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"
        },
        {
          "name": "tokenProgram",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        },
        {
          "name": "quoteTokenProgram"
        },
        {
          "name": "associatedTokenProgram",
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        },
        {
          "name": "quoteBondingCurve",
          "optional": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.quote_mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "milestones",
          "docs": [
            "Required when the vault has dev-token milestones."
          ],
          "optional": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  105,
                  108,
                  101,
                  115,
                  116,
                  111,
                  110,
                  101,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "minTokensOut",
          "type": "u64"
        },
        {
          "name": "maxTokensOut",
          "type": "u64"
        },
        {
          "name": "minSeed",
          "type": "u64"
        },
        {
          "name": "maxSeed",
          "type": "u64"
        }
      ]
    },
    {
      "name": "expireDevEpoch",
      "docs": [
        "Permissionless, after expiry: unclaimed dev tokens are burned."
      ],
      "discriminator": [
        144,
        233,
        215,
        248,
        104,
        230,
        143,
        217
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          },
          "relations": [
            "epoch"
          ]
        },
        {
          "name": "inbox",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "mint",
          "writable": true
        },
        {
          "name": "devLockTokenAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  118,
                  95,
                  108,
                  111,
                  99,
                  107
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "epoch",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  118,
                  95,
                  101,
                  112,
                  111,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "vault"
              },
              {
                "kind": "account",
                "path": "epoch.epoch_id",
                "account": "rewardEpoch"
              }
            ]
          }
        },
        {
          "name": "payer",
          "writable": true,
          "relations": [
            "epoch"
          ]
        },
        {
          "name": "tokenProgram",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        }
      ],
      "args": []
    },
    {
      "name": "expireHeldShare",
      "docs": [
        "Permissionless after the deadline: the slot's share goes to buy and",
        "burn, now and from now on."
      ],
      "discriminator": [
        10,
        159,
        222,
        187,
        63,
        182,
        44,
        65
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "heldShare",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "slot",
          "type": "u8"
        }
      ]
    },
    {
      "name": "expireRewardsEpoch",
      "discriminator": [
        198,
        208,
        107,
        73,
        10,
        194,
        76,
        147
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          },
          "relations": [
            "epoch"
          ]
        },
        {
          "name": "epoch",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  112,
                  111,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "vault"
              },
              {
                "kind": "account",
                "path": "epoch.epoch_id",
                "account": "rewardEpoch"
              }
            ]
          }
        },
        {
          "name": "payer",
          "writable": true,
          "relations": [
            "epoch"
          ]
        }
      ],
      "args": []
    },
    {
      "name": "fireMilestone",
      "docs": [
        "Permissionless. Applies the confirmed milestone: reserve release and",
        "dev-token release. One milestone per window."
      ],
      "discriminator": [
        51,
        156,
        195,
        225,
        66,
        57,
        120,
        14
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          },
          "relations": [
            "milestones"
          ]
        },
        {
          "name": "milestones",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  105,
                  108,
                  101,
                  115,
                  116,
                  111,
                  110,
                  101,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "initVault",
      "docs": [
        "Creates the vault for a mint. The mint keypair must sign, and pump.fun",
        "must not have created the coin yet (a vault can never be made, or made",
        "again, for a live coin). Takes the",
        "inbox rent reserve, the dev-buy deposit (lamports or quote tokens) and,",
        "on a custom pair, the rent prepayment. Remaining accounts: the team",
        "wallets, in order."
      ],
      "discriminator": [
        77,
        79,
        85,
        150,
        33,
        217,
        52,
        106
      ],
      "accounts": [
        {
          "name": "launcher",
          "writable": true,
          "signer": true
        },
        {
          "name": "mint",
          "docs": [
            "The coin's mint keypair. It signs pump's create_v2 in the same launch,",
            "so requiring it here ties the vault to whoever launches the coin."
          ],
          "signer": true
        },
        {
          "name": "platform",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "mint"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "mint"
              }
            ]
          }
        },
        {
          "name": "bondingCurve",
          "docs": [
            "yet: a vault is made before pump.fun creates the coin, never after."
          ],
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "mint"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "milestones",
          "docs": [
            "Created only when the launch has a milestone table."
          ],
          "writable": true,
          "optional": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  105,
                  108,
                  101,
                  115,
                  116,
                  111,
                  110,
                  101,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "mint"
              }
            ]
          }
        },
        {
          "name": "quoteMint",
          "docs": [
            "(kind and contents are checked here and again at binding)."
          ]
        },
        {
          "name": "quoteTokenProgram",
          "docs": [
            "Token quote only."
          ],
          "optional": true
        },
        {
          "name": "inboxQuoteAccount",
          "docs": [
            "quote mint; address checked, created here."
          ],
          "writable": true,
          "optional": true
        },
        {
          "name": "launcherQuoteAccount",
          "docs": [
            "program checks that the launcher may spend it."
          ],
          "writable": true,
          "optional": true
        },
        {
          "name": "associatedTokenProgram",
          "optional": true,
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "args",
          "type": {
            "defined": {
              "name": "initVaultArgs"
            }
          }
        }
      ]
    },
    {
      "name": "initializePlatform",
      "docs": [
        "One-time setup. Only the program's upgrade authority may call it."
      ],
      "discriminator": [
        119,
        201,
        101,
        45,
        75,
        122,
        89,
        3
      ],
      "accounts": [
        {
          "name": "upgradeAuthority",
          "writable": true,
          "signer": true
        },
        {
          "name": "platform",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        },
        {
          "name": "program",
          "address": "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW"
        },
        {
          "name": "programData"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "args",
          "type": {
            "defined": {
              "name": "initializePlatformArgs"
            }
          }
        }
      ]
    },
    {
      "name": "latchGraduation",
      "docs": [
        "Permissionless, no pump.fun call. Sets the graduation latch when the",
        "coin is detached, or LATCH_FALLBACK_SECS after note_completion."
      ],
      "discriminator": [
        225,
        0,
        93,
        142,
        22,
        193,
        112,
        188
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "bondingCurve",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "inboxQuoteAccount",
          "optional": true
        }
      ],
      "args": []
    },
    {
      "name": "noteCompletion",
      "docs": [
        "Permissionless. Records that the curve is complete; starts the wait of",
        "the fallback latch."
      ],
      "discriminator": [
        120,
        111,
        143,
        20,
        117,
        138,
        159,
        0
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "bondingCurve",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        }
      ],
      "args": []
    },
    {
      "name": "observeMarket",
      "docs": [
        "Permissionless reading of the coin's market cap (price x fixed supply).",
        "Must be a top-level instruction and alone in its transaction apart from",
        "compute budget instructions."
      ],
      "discriminator": [
        165,
        112,
        165,
        82,
        197,
        36,
        150,
        191
      ],
      "accounts": [
        {
          "name": "vault",
          "docs": [
            "Read-only: readings never compete with collects and buybacks."
          ],
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          },
          "relations": [
            "milestones"
          ]
        },
        {
          "name": "milestones",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  105,
                  108,
                  101,
                  115,
                  116,
                  111,
                  110,
                  101,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "bondingCurve",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "instructions",
          "address": "Sysvar1nstructions1111111111111111111111111"
        },
        {
          "name": "pool",
          "optional": true
        },
        {
          "name": "poolBaseTokenAccount",
          "optional": true
        },
        {
          "name": "poolQuoteTokenAccount",
          "optional": true
        }
      ],
      "args": []
    },
    {
      "name": "payPlatform",
      "docs": [
        "Permissionless: pays the whole platform bucket to the treasury."
      ],
      "discriminator": [
        58,
        135,
        149,
        193,
        199,
        230,
        249,
        77
      ],
      "accounts": [
        {
          "name": "platform",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "treasury",
          "writable": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        },
        {
          "name": "inboxQuoteAccount",
          "writable": true,
          "optional": true
        },
        {
          "name": "quoteMint",
          "optional": true
        },
        {
          "name": "treasuryTokenAccount",
          "writable": true,
          "optional": true
        },
        {
          "name": "quoteTokenProgram",
          "optional": true
        }
      ],
      "args": []
    },
    {
      "name": "payTeamMember",
      "docs": [
        "Permissionless: pays everything owed to team member `index`."
      ],
      "discriminator": [
        128,
        198,
        154,
        52,
        200,
        217,
        102,
        13
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "memberWallet",
          "writable": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        },
        {
          "name": "payer",
          "docs": [
            "Token quote: pays for the member's token account only when `create_if_missing`."
          ],
          "writable": true,
          "signer": true,
          "optional": true
        },
        {
          "name": "inboxQuoteAccount",
          "writable": true,
          "optional": true
        },
        {
          "name": "quoteMint",
          "optional": true
        },
        {
          "name": "memberTokenAccount",
          "writable": true,
          "optional": true
        },
        {
          "name": "quoteTokenProgram",
          "optional": true
        },
        {
          "name": "associatedTokenProgram",
          "optional": true,
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        }
      ],
      "args": [
        {
          "name": "index",
          "type": "u8"
        },
        {
          "name": "createIfMissing",
          "type": "bool"
        }
      ]
    },
    {
      "name": "postDevEpoch",
      "discriminator": [
        40,
        186,
        92,
        238,
        117,
        107,
        211,
        121
      ],
      "accounts": [
        {
          "name": "rewardsAuthority",
          "writable": true,
          "signer": true,
          "relations": [
            "platform"
          ]
        },
        {
          "name": "platform",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          },
          "relations": [
            "milestones"
          ]
        },
        {
          "name": "milestones",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  105,
                  108,
                  101,
                  115,
                  116,
                  111,
                  110,
                  101,
                  115
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "epoch",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  118,
                  95,
                  101,
                  112,
                  111,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "vault"
              },
              {
                "kind": "account",
                "path": "vault.next_dev_epoch",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "merkleRoot",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "totalTokens",
          "type": "u64"
        },
        {
          "name": "numLeaves",
          "type": "u32"
        },
        {
          "name": "minLeafAmount",
          "type": "u64"
        },
        {
          "name": "claimWindowSecs",
          "type": "i64"
        },
        {
          "name": "commitment",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "milestoneIndex",
          "type": "u8"
        }
      ]
    },
    {
      "name": "postRewardsEpoch",
      "docs": [
        "Rewards authority only. Reserves `total_amount` of the holder bucket",
        "for a merkle tree of (index, holder, amount) leaves."
      ],
      "discriminator": [
        162,
        4,
        127,
        82,
        81,
        251,
        121,
        245
      ],
      "accounts": [
        {
          "name": "rewardsAuthority",
          "writable": true,
          "signer": true,
          "relations": [
            "platform"
          ]
        },
        {
          "name": "platform",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "epoch",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  112,
                  111,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "vault"
              },
              {
                "kind": "account",
                "path": "vault.next_epoch",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "merkleRoot",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "totalAmount",
          "type": "u64"
        },
        {
          "name": "numLeaves",
          "type": "u32"
        },
        {
          "name": "claimWindowSecs",
          "type": "i64"
        },
        {
          "name": "commitment",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "minLeafAmount",
          "type": "u64"
        }
      ]
    },
    {
      "name": "raiseBuybackSlippage",
      "docs": [
        "Vault authority only, allowed on a locked vault too: RAISES the",
        "buyback slippage tolerance (never lowers it, never above the hard cap)."
      ],
      "discriminator": [
        151,
        50,
        212,
        166,
        32,
        92,
        116,
        19
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "vault"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "newSlippageBps",
          "type": "u16"
        }
      ]
    },
    {
      "name": "registerHeldShare",
      "docs": [
        "Launcher and the coin's mint keypair, before the vault exists. Reserves",
        "team slot `slot` for a one-off claim key with a deadline."
      ],
      "discriminator": [
        82,
        106,
        167,
        25,
        58,
        137,
        36,
        97
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "mint",
          "docs": [
            "The coin's mint keypair, which also signs pump.fun's create_v2."
          ],
          "signer": true
        },
        {
          "name": "vault",
          "docs": [
            "in the handler with `is_ours`), so a share can never be registered for",
            "a coin that already trades."
          ],
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "mint"
              }
            ]
          }
        },
        {
          "name": "heldShare",
          "writable": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "slot",
          "type": "u8"
        },
        {
          "name": "claimKey",
          "type": "pubkey"
        },
        {
          "name": "deadlineTs",
          "type": "i64"
        }
      ]
    },
    {
      "name": "releaseDevTokens",
      "docs": [
        "Permissionless. Sends the vested part of the creator portion of the",
        "dev lock to a token account owned by the stored creator wallet."
      ],
      "discriminator": [
        55,
        184,
        218,
        165,
        190,
        45,
        85,
        42
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "mint"
        },
        {
          "name": "devLockTokenAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  118,
                  95,
                  108,
                  111,
                  99,
                  107
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "creatorTokenAccount",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        }
      ],
      "args": []
    },
    {
      "name": "releaseReserve",
      "docs": [
        "Permissionless. Moves the whole reserve to the buyback bucket once the",
        "deadline has passed or the vault is detached."
      ],
      "discriminator": [
        170,
        102,
        52,
        144,
        33,
        176,
        41,
        60
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "releaseStalledRewards",
      "docs": [
        "Permissionless, only with the creator's stall rule on: the holder",
        "bucket sat due for a whole period, so it goes to buy and burn. Rounds",
        "already posted stay claimable."
      ],
      "discriminator": [
        107,
        197,
        96,
        46,
        62,
        91,
        0,
        162
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "revealSamples",
      "discriminator": [
        8,
        141,
        252,
        99,
        174,
        70,
        2,
        192
      ],
      "accounts": [
        {
          "name": "rewardsAuthority",
          "signer": true,
          "relations": [
            "platform"
          ]
        },
        {
          "name": "platform",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "seed",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    },
    {
      "name": "rollSamples",
      "discriminator": [
        248,
        187,
        235,
        201,
        196,
        66,
        230,
        81
      ],
      "accounts": [
        {
          "name": "rewardsAuthority",
          "signer": true,
          "relations": [
            "platform"
          ]
        },
        {
          "name": "platform",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "seed",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "nextCommitment",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "nextPeriodSlots",
          "type": "u64"
        }
      ]
    },
    {
      "name": "setGuardian",
      "discriminator": [
        147,
        243,
        50,
        121,
        154,
        164,
        50,
        30
      ],
      "accounts": [
        {
          "name": "guardian",
          "signer": true,
          "relations": [
            "platform"
          ]
        },
        {
          "name": "newGuardian",
          "signer": true
        },
        {
          "name": "platform",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "settleTrial",
      "docs": [
        "Permissionless, after the window: the same end as walking away."
      ],
      "discriminator": [
        68,
        6,
        114,
        205,
        176,
        74,
        222,
        54
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "sweepInboxLamports",
      "docs": [
        "Permissionless, token-quote vaults: lamports on the inbox above its",
        "rent reserve and the rent prepayment belong to no bucket and go to the",
        "platform treasury."
      ],
      "discriminator": [
        94,
        127,
        112,
        122,
        6,
        43,
        208,
        138
      ],
      "accounts": [
        {
          "name": "platform",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "treasury",
          "writable": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "sync",
      "docs": [
        "Permissionless. Books what is already in the vault without touching",
        "pump.fun."
      ],
      "discriminator": [
        4,
        219,
        40,
        164,
        21,
        157,
        189,
        88
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "bondingCurve",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "inboxQuoteAccount",
          "optional": true
        }
      ],
      "args": []
    },
    {
      "name": "unwrapQuote",
      "docs": [
        "Permissionless, SOL coins: closes a wrapped-SOL account owned by the",
        "inbox into the inbox and books the lamports."
      ],
      "discriminator": [
        228,
        164,
        235,
        228,
        105,
        188,
        144,
        168
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inboxQuoteAccount",
          "writable": true
        },
        {
          "name": "quoteTokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "bondingCurve",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        }
      ],
      "args": []
    },
    {
      "name": "updatePlatform",
      "docs": [
        "Admin only. Fee within the hard cap and only for vaults created",
        "afterwards; admin and rewards authority are only proposed here; which",
        "quote kinds new vaults may use."
      ],
      "discriminator": [
        46,
        78,
        138,
        189,
        47,
        163,
        120,
        85
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "platform"
          ]
        },
        {
          "name": "platform",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "args",
          "type": {
            "defined": {
              "name": "updatePlatformArgs"
            }
          }
        }
      ]
    },
    {
      "name": "updateRules",
      "docs": [
        "Vault authority only, and only while the vault is not locked.",
        "Remaining accounts: the team wallets, in order."
      ],
      "discriminator": [
        9,
        156,
        238,
        50,
        25,
        101,
        141,
        28
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "vault"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "args",
          "type": {
            "defined": {
              "name": "rulesArgs"
            }
          }
        }
      ]
    },
    {
      "name": "vetoRewardsAuthority",
      "discriminator": [
        239,
        66,
        172,
        105,
        34,
        32,
        229,
        186
      ],
      "accounts": [
        {
          "name": "guardian",
          "signer": true,
          "relations": [
            "platform"
          ]
        },
        {
          "name": "platform",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "walkAway",
      "docs": [
        "Vault authority only: gives the held share up to buy and burn and locks",
        "the rules for good."
      ],
      "discriminator": [
        201,
        163,
        105,
        221,
        68,
        233,
        96,
        77
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "vault"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        }
      ],
      "args": []
    }
  ],
  "accounts": [
    {
      "name": "heldShare",
      "discriminator": [
        96,
        125,
        199,
        2,
        81,
        18,
        38,
        57
      ]
    },
    {
      "name": "milestones",
      "discriminator": [
        151,
        111,
        187,
        203,
        80,
        227,
        12,
        222
      ]
    },
    {
      "name": "platform",
      "discriminator": [
        77,
        92,
        204,
        58,
        187,
        98,
        91,
        12
      ]
    },
    {
      "name": "rewardEpoch",
      "discriminator": [
        214,
        103,
        106,
        97,
        14,
        4,
        33,
        156
      ]
    },
    {
      "name": "vault",
      "discriminator": [
        211,
        8,
        232,
        43,
        2,
        152,
        117,
        119
      ]
    }
  ],
  "events": [
    {
      "name": "buybackBurned",
      "discriminator": [
        186,
        84,
        241,
        202,
        152,
        185,
        0,
        115
      ]
    },
    {
      "name": "completionNoted",
      "discriminator": [
        64,
        150,
        141,
        26,
        63,
        204,
        250,
        163
      ]
    },
    {
      "name": "devBuyCancelled",
      "discriminator": [
        67,
        17,
        138,
        90,
        120,
        184,
        91,
        242
      ]
    },
    {
      "name": "devBuyExecuted",
      "discriminator": [
        33,
        80,
        119,
        197,
        122,
        243,
        233,
        194
      ]
    },
    {
      "name": "devEpochCancelled",
      "discriminator": [
        18,
        170,
        177,
        110,
        178,
        157,
        161,
        199
      ]
    },
    {
      "name": "devEpochExpired",
      "discriminator": [
        48,
        183,
        93,
        47,
        219,
        214,
        209,
        69
      ]
    },
    {
      "name": "devEpochPosted",
      "discriminator": [
        65,
        161,
        158,
        58,
        242,
        100,
        35,
        166
      ]
    },
    {
      "name": "devTokensClaimed",
      "discriminator": [
        7,
        93,
        3,
        128,
        135,
        130,
        132,
        71
      ]
    },
    {
      "name": "devTokensReleased",
      "discriminator": [
        183,
        134,
        153,
        229,
        86,
        9,
        85,
        149
      ]
    },
    {
      "name": "devVestingStarted",
      "discriminator": [
        95,
        77,
        107,
        187,
        229,
        171,
        104,
        255
      ]
    },
    {
      "name": "feesCollected",
      "discriminator": [
        233,
        23,
        117,
        225,
        107,
        178,
        254,
        8
      ]
    },
    {
      "name": "graduated",
      "discriminator": [
        51,
        241,
        66,
        50,
        140,
        245,
        156,
        192
      ]
    },
    {
      "name": "heldShareClaimed",
      "discriminator": [
        108,
        215,
        114,
        102,
        190,
        131,
        16,
        146
      ]
    },
    {
      "name": "heldShareClosed",
      "discriminator": [
        81,
        97,
        61,
        66,
        80,
        232,
        77,
        112
      ]
    },
    {
      "name": "heldShareExpired",
      "discriminator": [
        44,
        127,
        1,
        244,
        195,
        73,
        243,
        188
      ]
    },
    {
      "name": "heldShareRegistered",
      "discriminator": [
        253,
        75,
        80,
        232,
        241,
        173,
        188,
        28
      ]
    },
    {
      "name": "inboxLamportsSwept",
      "discriminator": [
        196,
        160,
        208,
        195,
        17,
        128,
        186,
        201
      ]
    },
    {
      "name": "marketObserved",
      "discriminator": [
        170,
        90,
        103,
        217,
        153,
        55,
        234,
        182
      ]
    },
    {
      "name": "milestoneArmed",
      "discriminator": [
        21,
        248,
        71,
        29,
        44,
        105,
        184,
        191
      ]
    },
    {
      "name": "milestoneConfirmed",
      "discriminator": [
        141,
        115,
        143,
        61,
        58,
        58,
        46,
        110
      ]
    },
    {
      "name": "milestoneDisarmed",
      "discriminator": [
        6,
        125,
        40,
        3,
        251,
        36,
        222,
        247
      ]
    },
    {
      "name": "milestoneFired",
      "discriminator": [
        245,
        242,
        32,
        125,
        162,
        225,
        119,
        196
      ]
    },
    {
      "name": "platformInitialized",
      "discriminator": [
        16,
        222,
        212,
        5,
        213,
        140,
        112,
        162
      ]
    },
    {
      "name": "platformPaid",
      "discriminator": [
        184,
        170,
        218,
        39,
        0,
        238,
        11,
        78
      ]
    },
    {
      "name": "platformUpdated",
      "discriminator": [
        75,
        10,
        83,
        45,
        92,
        4,
        133,
        128
      ]
    },
    {
      "name": "rentRefunded",
      "discriminator": [
        72,
        130,
        167,
        162,
        237,
        58,
        97,
        203
      ]
    },
    {
      "name": "reserveReleased",
      "discriminator": [
        155,
        224,
        78,
        183,
        56,
        98,
        13,
        147
      ]
    },
    {
      "name": "rewardClaimed",
      "discriminator": [
        49,
        28,
        87,
        84,
        158,
        48,
        229,
        175
      ]
    },
    {
      "name": "rewardsEpochCancelled",
      "discriminator": [
        28,
        249,
        219,
        138,
        120,
        136,
        205,
        250
      ]
    },
    {
      "name": "rewardsEpochExpired",
      "discriminator": [
        109,
        232,
        156,
        194,
        78,
        100,
        75,
        253
      ]
    },
    {
      "name": "rewardsEpochPosted",
      "discriminator": [
        120,
        60,
        21,
        61,
        196,
        148,
        10,
        118
      ]
    },
    {
      "name": "rulesUpdated",
      "discriminator": [
        100,
        24,
        7,
        239,
        176,
        206,
        193,
        94
      ]
    },
    {
      "name": "samplesAbandoned",
      "discriminator": [
        213,
        93,
        250,
        14,
        162,
        204,
        142,
        67
      ]
    },
    {
      "name": "samplesCommitted",
      "discriminator": [
        36,
        134,
        206,
        97,
        95,
        42,
        235,
        47
      ]
    },
    {
      "name": "samplesRevealed",
      "discriminator": [
        73,
        198,
        155,
        169,
        145,
        179,
        178,
        133
      ]
    },
    {
      "name": "stalledDevTokensBurned",
      "discriminator": [
        161,
        76,
        129,
        134,
        224,
        166,
        91,
        175
      ]
    },
    {
      "name": "stalledRewardsReleased",
      "discriminator": [
        156,
        50,
        179,
        182,
        210,
        187,
        13,
        26
      ]
    },
    {
      "name": "teamMemberPaid",
      "discriminator": [
        241,
        195,
        40,
        88,
        235,
        166,
        98,
        9
      ]
    },
    {
      "name": "trialCommitted",
      "discriminator": [
        101,
        115,
        239,
        248,
        18,
        176,
        34,
        61
      ]
    },
    {
      "name": "trialForfeited",
      "discriminator": [
        203,
        234,
        65,
        117,
        55,
        86,
        123,
        54
      ]
    },
    {
      "name": "trialStarted",
      "discriminator": [
        148,
        69,
        184,
        116,
        101,
        5,
        108,
        162
      ]
    },
    {
      "name": "vaultActivated",
      "discriminator": [
        76,
        220,
        220,
        110,
        216,
        252,
        88,
        84
      ]
    },
    {
      "name": "vaultClosed",
      "discriminator": [
        238,
        129,
        38,
        228,
        227,
        118,
        249,
        215
      ]
    },
    {
      "name": "vaultDetached",
      "discriminator": [
        195,
        242,
        21,
        82,
        68,
        251,
        14,
        10
      ]
    },
    {
      "name": "vaultInitialized",
      "discriminator": [
        180,
        43,
        207,
        2,
        18,
        71,
        3,
        75
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "platformFeeTooHigh",
      "msg": "Platform fee is above the hard-coded maximum"
    },
    {
      "code": 6001,
      "name": "notPlatformAdmin",
      "msg": "Signer is not the platform admin"
    },
    {
      "code": 6002,
      "name": "notUpgradeAuthority",
      "msg": "Signer is not the program upgrade authority"
    },
    {
      "code": 6003,
      "name": "notRewardsAuthority",
      "msg": "Signer is not the platform rewards authority"
    },
    {
      "code": 6004,
      "name": "notVaultAuthority",
      "msg": "Signer is not the vault authority"
    },
    {
      "code": 6005,
      "name": "invalidSplit",
      "msg": "Split must sum to exactly 10000 bps"
    },
    {
      "code": 6006,
      "name": "invalidAddress",
      "msg": "Address must not be the default public key"
    },
    {
      "code": 6007,
      "name": "rulesLocked",
      "msg": "Vault rules are locked forever"
    },
    {
      "code": 6008,
      "name": "invalidBuybackParams",
      "msg": "Buyback parameters are outside the allowed range"
    },
    {
      "code": 6009,
      "name": "invalidDevLockParams",
      "msg": "Dev lock cliff or duration is outside the allowed range"
    },
    {
      "code": 6010,
      "name": "mathOverflow",
      "msg": "Arithmetic overflow"
    },
    {
      "code": 6011,
      "name": "inboxUnderfunded",
      "msg": "Inbox holds fewer lamports than the vault has accounted for"
    },
    {
      "code": 6012,
      "name": "nothingToPay",
      "msg": "Nothing to pay out"
    },
    {
      "code": 6013,
      "name": "wrongRecipient",
      "msg": "Recipient does not match the wallet stored on chain"
    },
    {
      "code": 6014,
      "name": "wrongMint",
      "msg": "Account does not belong to this vault's mint"
    },
    {
      "code": 6015,
      "name": "invalidBondingCurve",
      "msg": "Bonding curve account is invalid"
    },
    {
      "code": 6016,
      "name": "invalidPool",
      "msg": "PumpSwap pool account is invalid or not the coin's canonical pool"
    },
    {
      "code": 6017,
      "name": "curveComplete",
      "msg": "Bonding curve is complete: buyback on the curve is no longer possible"
    },
    {
      "code": 6018,
      "name": "unsupportedQuoteMint",
      "msg": "Only SOL-paired coins are supported"
    },
    {
      "code": 6019,
      "name": "zeroSpend",
      "msg": "Spend must be greater than zero"
    },
    {
      "code": 6020,
      "name": "spendAboveMax",
      "msg": "Spend is above the vault's per-call maximum"
    },
    {
      "code": 6021,
      "name": "spendAboveBucket",
      "msg": "Spend is above the buyback bucket"
    },
    {
      "code": 6022,
      "name": "spendAboveImpactCap",
      "msg": "Spend is too large relative to the curve's reserves"
    },
    {
      "code": 6023,
      "name": "buybackTooSoon",
      "msg": "Buyback called before the minimum interval elapsed"
    },
    {
      "code": 6024,
      "name": "slippageTooLoose",
      "msg": "min_tokens_out is below the on-chain slippage floor"
    },
    {
      "code": 6025,
      "name": "slippageExceeded",
      "msg": "Fewer tokens were received than min_tokens_out"
    },
    {
      "code": 6026,
      "name": "bucketExceeded",
      "msg": "Buy cost more lamports than the bucket holds"
    },
    {
      "code": 6027,
      "name": "devBuyAlreadyDone",
      "msg": "Dev buy was already executed or cancelled"
    },
    {
      "code": 6028,
      "name": "noDevBuyPending",
      "msg": "No dev buy was funded for this vault"
    },
    {
      "code": 6029,
      "name": "nothingVested",
      "msg": "No dev tokens are releasable yet"
    },
    {
      "code": 6030,
      "name": "invalidEpochParams",
      "msg": "Rewards epoch parameters are invalid"
    },
    {
      "code": 6031,
      "name": "epochAboveBucket",
      "msg": "Epoch total is above the holder rewards bucket"
    },
    {
      "code": 6032,
      "name": "claimWindowTooShort",
      "msg": "Claim window is shorter than the platform minimum"
    },
    {
      "code": 6033,
      "name": "epochExpired",
      "msg": "Rewards epoch has expired"
    },
    {
      "code": 6034,
      "name": "epochNotExpired",
      "msg": "Rewards epoch has not expired yet"
    },
    {
      "code": 6035,
      "name": "alreadyClaimed",
      "msg": "Reward was already claimed"
    },
    {
      "code": 6036,
      "name": "invalidProof",
      "msg": "Merkle proof is invalid"
    },
    {
      "code": 6037,
      "name": "invalidLeafIndex",
      "msg": "Leaf index is out of range"
    },
    {
      "code": 6038,
      "name": "epochOverdrawn",
      "msg": "Claims would exceed the epoch total"
    },
    {
      "code": 6039,
      "name": "platformFeeAboveExpected",
      "msg": "Platform fee in force is above the maximum the launcher accepted"
    },
    {
      "code": 6040,
      "name": "vaultNotActive",
      "msg": "Vault is not active: the coin has not been verified on pump.fun yet"
    },
    {
      "code": 6041,
      "name": "creatorNotInbox",
      "msg": "The coin's pump.fun creator is not this vault's inbox"
    },
    {
      "code": 6042,
      "name": "unsupportedCoinType",
      "msg": "Coin type is not supported (mayhem, cashback, holder-reward or not Token-2022)"
    },
    {
      "code": 6043,
      "name": "vaultAlreadyActive",
      "msg": "Vault is already active"
    },
    {
      "code": 6044,
      "name": "vaultBindable",
      "msg": "The coin passes the binding check: activate the vault instead of closing it"
    },
    {
      "code": 6045,
      "name": "bucketBelowMinimum",
      "msg": "Buyback bucket is below the minimum spend"
    },
    {
      "code": 6046,
      "name": "spendBelowMinimum",
      "msg": "Spend is below the minimum share of what the limits allow"
    },
    {
      "code": 6047,
      "name": "buybackUnavailable",
      "msg": "The venue allows less than the minimum spend right now"
    },
    {
      "code": 6048,
      "name": "spendWouldCompleteCurve",
      "msg": "Spend would complete the bonding curve"
    },
    {
      "code": 6049,
      "name": "rentAboveCushion",
      "msg": "pump.fun charged more rent than the cushion covers"
    },
    {
      "code": 6050,
      "name": "invalidFeeData",
      "msg": "pump.fun fee program returned no usable fee data"
    },
    {
      "code": 6051,
      "name": "slippageNotRaised",
      "msg": "Slippage tolerance can only be raised"
    },
    {
      "code": 6052,
      "name": "notPendingAdmin",
      "msg": "Signer is not the pending admin"
    },
    {
      "code": 6053,
      "name": "notGuardian",
      "msg": "Signer is not the platform guardian"
    },
    {
      "code": 6054,
      "name": "noPendingRewardsAuthority",
      "msg": "No rewards authority change is pending"
    },
    {
      "code": 6055,
      "name": "timelockNotElapsed",
      "msg": "Rewards authority time lock has not elapsed"
    },
    {
      "code": 6056,
      "name": "epochAboveCap",
      "msg": "Epoch total is above the per-epoch share of the holder bucket"
    },
    {
      "code": 6057,
      "name": "epochTooSoon",
      "msg": "Previous rewards epoch of this vault was posted too recently"
    },
    {
      "code": 6058,
      "name": "claimNotOpen",
      "msg": "Claims for this epoch have not opened yet"
    },
    {
      "code": 6059,
      "name": "leafBelowMinimum",
      "msg": "Leaf is below the epoch's minimum payable amount"
    },
    {
      "code": 6060,
      "name": "quoteKindDisabled",
      "msg": "This quote kind is switched off for new vaults"
    },
    {
      "code": 6061,
      "name": "quoteMintMismatch",
      "msg": "The coin's quote differs from the one declared at init"
    },
    {
      "code": 6062,
      "name": "quoteNotSol",
      "msg": "Only for SOL-quoted vaults"
    },
    {
      "code": 6063,
      "name": "milestonesNotAllowedForQuote",
      "msg": "Milestones and a reserve share are not available on a custom pair"
    },
    {
      "code": 6064,
      "name": "seedOutOfRange",
      "msg": "The curve's seed is outside the range the launcher signed"
    },
    {
      "code": 6065,
      "name": "graduationNotLatched",
      "msg": "The curve is complete: send collect (or latch_graduation) first"
    },
    {
      "code": 6066,
      "name": "notGraduated",
      "msg": "The vault has not latched graduation"
    },
    {
      "code": 6067,
      "name": "completionNotNoted",
      "msg": "Completion was not noted or the curve is not complete"
    },
    {
      "code": 6068,
      "name": "latchTooEarly",
      "msg": "The fallback latch must wait after note_completion"
    },
    {
      "code": 6069,
      "name": "invalidTeam",
      "msg": "Invalid team list"
    },
    {
      "code": 6070,
      "name": "teamSlotOwed",
      "msg": "A team slot with money owed cannot change wallet"
    },
    {
      "code": 6071,
      "name": "recipientAccountMissing",
      "msg": "The recipient's token account does not exist"
    },
    {
      "code": 6072,
      "name": "invalidMilestones",
      "msg": "Invalid milestone table"
    },
    {
      "code": 6073,
      "name": "milestoneBelowFloor",
      "msg": "First milestone is below twice the seed"
    },
    {
      "code": 6074,
      "name": "devMilestoneBelowGraduation",
      "msg": "A dev-token milestone is below 1.5x the graduation market cap"
    },
    {
      "code": 6075,
      "name": "marketUnavailable",
      "msg": "No market to read (curve complete, pool missing)"
    },
    {
      "code": 6076,
      "name": "observeNotAlone",
      "msg": "observe_market must be top level and alone in its transaction"
    },
    {
      "code": 6077,
      "name": "milestoneNotReady",
      "msg": "No confirmed milestone window"
    },
    {
      "code": 6078,
      "name": "reserveNotReleasable",
      "msg": "The reserve can be released only after the deadline or on a detached vault"
    },
    {
      "code": 6079,
      "name": "invalidReserveDeadline",
      "msg": "Invalid reserve deadline"
    },
    {
      "code": 6080,
      "name": "sampleCommitmentOpen",
      "msg": "A sampling period is already open"
    },
    {
      "code": 6081,
      "name": "noSampleCommitment",
      "msg": "No sampling period is open"
    },
    {
      "code": 6082,
      "name": "samplePeriodNotOver",
      "msg": "The sampling period is not over"
    },
    {
      "code": 6083,
      "name": "invalidSampleSeed",
      "msg": "The seed does not match the commitment"
    },
    {
      "code": 6084,
      "name": "abandonTooEarly",
      "msg": "The rewards authority must wait before abandoning"
    },
    {
      "code": 6085,
      "name": "invalidMinEligibleBalance",
      "msg": "Invalid minimum eligible balance"
    },
    {
      "code": 6086,
      "name": "devBuyRequired",
      "msg": "A vault with dev-token milestones binds only through dev_buy"
    },
    {
      "code": 6087,
      "name": "devBuyNotFirst",
      "msg": "The dev buy must be the first trade on the curve"
    },
    {
      "code": 6088,
      "name": "devBuyAboveMax",
      "msg": "The dev buy bought more than max_tokens_out"
    },
    {
      "code": 6089,
      "name": "devEpochAbovePending",
      "msg": "More than the fired milestones released"
    },
    {
      "code": 6090,
      "name": "devLeafBelowMinimum",
      "msg": "Leaf below the epoch's minimum"
    },
    {
      "code": 6091,
      "name": "devLockUnderfunded",
      "msg": "The dev lock account holds less than it owes"
    },
    {
      "code": 6092,
      "name": "invalidLoyaltyParams",
      "msg": "Invalid loyalty settings"
    },
    {
      "code": 6093,
      "name": "wrongQuoteAccount",
      "msg": "Not the vault's quote account"
    },
    {
      "code": 6094,
      "name": "wrongEpochAsset",
      "msg": "The epoch is for a different asset"
    },
    {
      "code": 6095,
      "name": "alreadyGraduated",
      "msg": "The vault already latched graduation"
    },
    {
      "code": 6096,
      "name": "nothingToSweep",
      "msg": "Nothing to sweep"
    },
    {
      "code": 6097,
      "name": "coinAlreadyCreated",
      "msg": "pump.fun already created this coin: a vault is made before the coin, never after"
    },
    {
      "code": 6098,
      "name": "quoteCurveRequired",
      "msg": "The quote coin's bonding curve account is required for this vault"
    },
    {
      "code": 6099,
      "name": "samplesNotRevealed",
      "msg": "A loyalty-weighted epoch needs at least one revealed sampling period"
    },
    {
      "code": 6100,
      "name": "devEpochAboveTranche",
      "msg": "The epoch names a milestone that released no dev tokens, or more than its tranche"
    },
    {
      "code": 6101,
      "name": "devBuyCompletesCurve",
      "msg": "the dev buy would complete the bonding curve"
    },
    {
      "code": 6102,
      "name": "curveFeesNotSwept",
      "msg": "Creator fees are still parked on the bonding curve: run collect first"
    },
    {
      "code": 6103,
      "name": "invalidRewardsStall",
      "msg": "The rewards stall period is outside the allowed range"
    },
    {
      "code": 6104,
      "name": "rewardsStallOff",
      "msg": "This coin has no rewards stall rule"
    },
    {
      "code": 6105,
      "name": "rewardsNotStalled",
      "msg": "The holder bucket is not stalled"
    },
    {
      "code": 6106,
      "name": "devNotStalled",
      "msg": "This dev tranche is not stalled"
    },
    {
      "code": 6107,
      "name": "sniperWindowTooLong",
      "msg": "The early window is longer than the allowed maximum"
    },
    {
      "code": 6108,
      "name": "invalidTrial",
      "msg": "The hold settings are invalid for this coin"
    },
    {
      "code": 6109,
      "name": "trialNotRunning",
      "msg": "No hold is running on this coin"
    },
    {
      "code": 6110,
      "name": "trialNotOver",
      "msg": "The hold is not over yet"
    },
    {
      "code": 6111,
      "name": "trialLapsed",
      "msg": "The window to collect the held share has passed"
    },
    {
      "code": 6112,
      "name": "trialNotLapsed",
      "msg": "The window to collect the held share has not passed yet"
    },
    {
      "code": 6113,
      "name": "invalidDevVesting",
      "msg": "Dev vesting from graduation needs a dev buy and a long enough schedule"
    },
    {
      "code": 6114,
      "name": "invalidTeamWallet",
      "msg": "A team wallet may not be one of this coin's own program addresses"
    },
    {
      "code": 6115,
      "name": "invalidHeldShare",
      "msg": "The held share for this slot was not registered, is not open or has passed its deadline"
    },
    {
      "code": 6116,
      "name": "invalidHeldDeadline",
      "msg": "The claim link deadline is outside the allowed range"
    },
    {
      "code": 6117,
      "name": "heldShareNotOpen",
      "msg": "The held share is not open"
    },
    {
      "code": 6118,
      "name": "heldDeadlinePassed",
      "msg": "The claim link deadline has passed"
    },
    {
      "code": 6119,
      "name": "heldShareNotClaimed",
      "msg": "This team slot is held for a claim link that has not been claimed"
    },
    {
      "code": 6120,
      "name": "heldSlotFixed",
      "msg": "A held team slot cannot be moved or dropped"
    },
    {
      "code": 6121,
      "name": "wrongClaimKey",
      "msg": "Signer is not this share's claim key"
    },
    {
      "code": 6122,
      "name": "heldShareNotExpired",
      "msg": "The claim link deadline has not passed yet"
    },
    {
      "code": 6123,
      "name": "vaultAlreadyExists",
      "msg": "A vault already exists for this coin"
    }
  ],
  "types": [
    {
      "name": "buybackBurned",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "quoteSpent",
            "type": "u64"
          },
          {
            "name": "tokensBought",
            "type": "u64"
          },
          {
            "name": "tokensBurned",
            "type": "u64"
          },
          {
            "name": "minTokensOut",
            "type": "u64"
          },
          {
            "name": "buybackLeft",
            "type": "u64"
          },
          {
            "name": "rentPaidByCranker",
            "type": "u64"
          },
          {
            "name": "onAmm",
            "type": "bool"
          },
          {
            "name": "impactCapCentiBps",
            "docs": [
              "Impact cap applied, in hundredths of a basis point of the reserves."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "completionNoted",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "at",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "devBuyCancelled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "refunded",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "devBuyExecuted",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "quoteSpent",
            "type": "u64"
          },
          {
            "name": "tokensLocked",
            "type": "u64"
          },
          {
            "name": "holderAllocTokens",
            "type": "u64"
          },
          {
            "name": "creatorPortionTokens",
            "type": "u64"
          },
          {
            "name": "lockStartTs",
            "type": "i64"
          },
          {
            "name": "cliffSecs",
            "type": "i64"
          },
          {
            "name": "vestingSecs",
            "type": "i64"
          },
          {
            "name": "vestStart",
            "docs": [
              "F6: 0 = the clock starts here, 1 = at the graduation latch."
            ],
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "devEpochCancelled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "epochId",
            "type": "u64"
          },
          {
            "name": "claimed",
            "type": "u64"
          },
          {
            "name": "returnedToPending",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "devEpochExpired",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "epochId",
            "type": "u64"
          },
          {
            "name": "claimed",
            "type": "u64"
          },
          {
            "name": "burned",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "devEpochPosted",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "epoch",
            "type": "pubkey"
          },
          {
            "name": "epochId",
            "type": "u64"
          },
          {
            "name": "merkleRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "totalTokens",
            "type": "u64"
          },
          {
            "name": "numLeaves",
            "type": "u32"
          },
          {
            "name": "claimStart",
            "type": "i64"
          },
          {
            "name": "expiresAt",
            "type": "i64"
          },
          {
            "name": "minLeafAmount",
            "type": "u64"
          },
          {
            "name": "commitment",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "weighting",
            "type": "u8"
          },
          {
            "name": "milestoneIndex",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "devTokensClaimed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "epochId",
            "type": "u64"
          },
          {
            "name": "index",
            "type": "u32"
          },
          {
            "name": "holder",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "devTokensReleased",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "creatorWallet",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "totalReleased",
            "type": "u64"
          },
          {
            "name": "totalLocked",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "devVestingStarted",
      "docs": [
        "F6: the graduation latch started the dev lock's clock."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "startTs",
            "type": "i64"
          },
          {
            "name": "cliffEndTs",
            "type": "i64"
          },
          {
            "name": "vestEndTs",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "feesCollected",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "quoteMint",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "toPlatform",
            "type": "u64"
          },
          {
            "name": "toBuyback",
            "type": "u64"
          },
          {
            "name": "toHolders",
            "type": "u64"
          },
          {
            "name": "toCreator",
            "type": "u64"
          },
          {
            "name": "toReserve",
            "type": "u64"
          },
          {
            "name": "reserveToBuyback",
            "docs": [
              "Part of the reserve share that went straight to the buyback bucket",
              "(fired milestones, deadline passed or vault detached). Included in",
              "neither to_buyback nor to_reserve."
            ],
            "type": "u64"
          },
          {
            "name": "dust",
            "type": "u64"
          },
          {
            "name": "phase",
            "docs": [
              "0 = bonding split, 1 = graduated split."
            ],
            "type": "u8"
          },
          {
            "name": "pumpCalled",
            "type": "bool"
          },
          {
            "name": "viaPumpCpi",
            "type": "bool"
          },
          {
            "name": "viaAmmCpi",
            "type": "bool"
          },
          {
            "name": "curveComplete",
            "type": "bool"
          },
          {
            "name": "toTrialEscrow",
            "docs": [
              "F5: the creator share held while the hold runs."
            ],
            "type": "u64"
          },
          {
            "name": "creatorRedirected",
            "docs": [
              "F5 and F7: the creator share sent to the buyback bucket instead of the",
              "team (hold forfeited, or an expired claim link's slot)."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "graduated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "graduatedAt",
            "type": "i64"
          },
          {
            "name": "slot",
            "type": "u64"
          },
          {
            "name": "via",
            "docs": [
              "0 = collect, 1 = fallback (latch_graduation)."
            ],
            "type": "u8"
          },
          {
            "name": "bookedUnderBondingSplit",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "heldShare",
      "docs": [
        "F7: a team share waiting for a claim link. PDA: [\"held\", mint, [slot u8]].",
        "",
        "The account's own address is what sits in `Vault.team[slot].wallet` until",
        "the claim key points the slot at a real wallet, so no money ever leaves the",
        "vault for a second escrow. Registered before the vault exists (the mint",
        "keypair is the only proof of \"this is the launcher\" at that point), which",
        "is also why it can never be made for a coin that already trades."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vault",
            "docs": [
              "[\"vault\", mint]. Stored for the checks and for indexing."
            ],
            "type": "pubkey"
          },
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "payer",
            "docs": [
              "Paid the rent; the only key that can close an unused share."
            ],
            "type": "pubkey"
          },
          {
            "name": "claimKey",
            "docs": [
              "The random one-off key inside the claim link. Never derived from a",
              "wallet signature, so one leaked signature cannot open another slot."
            ],
            "type": "pubkey"
          },
          {
            "name": "wallet",
            "docs": [
              "Default until claimed."
            ],
            "type": "pubkey"
          },
          {
            "name": "slot",
            "type": "u8"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "kind",
            "docs": [
              "1 = claim link (HELD_KIND_LINK)."
            ],
            "type": "u8"
          },
          {
            "name": "status",
            "docs": [
              "0 open, 2 claimed, 3 expired."
            ],
            "type": "u8"
          },
          {
            "name": "deadlineTs",
            "type": "i64"
          },
          {
            "name": "createdAt",
            "type": "i64"
          },
          {
            "name": "claimedAt",
            "type": "i64"
          },
          {
            "name": "reserved",
            "type": {
              "array": [
                "u8",
                64
              ]
            }
          }
        ]
      }
    },
    {
      "name": "heldShareClaimed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "slot",
            "type": "u8"
          },
          {
            "name": "wallet",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "heldShareClosed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "slot",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "heldShareExpired",
      "docs": [
        "F7: nobody claimed in time; what the slot had been credited moved to the",
        "buyback bucket and every later credit goes there too."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "slot",
            "type": "u8"
          },
          {
            "name": "moved",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "heldShareRegistered",
      "docs": [
        "F7: a team slot was registered as held for a claim link, before the vault."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "slot",
            "type": "u8"
          },
          {
            "name": "heldShare",
            "type": "pubkey"
          },
          {
            "name": "claimKey",
            "type": "pubkey"
          },
          {
            "name": "deadlineTs",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "inboxLamportsSwept",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "treasury",
            "type": "pubkey"
          },
          {
            "name": "lamports",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "initVaultArgs",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "rules",
            "type": {
              "defined": {
                "name": "rulesArgs"
              }
            }
          },
          {
            "name": "maxPlatformFeeBps",
            "docs": [
              "The highest platform fee the launcher accepts."
            ],
            "type": "u16"
          },
          {
            "name": "quoteKind",
            "docs": [
              "0 SOL, 1 USDC, 2 quote-control mint, 3 pump.fun coin."
            ],
            "type": "u8"
          },
          {
            "name": "devBuyAmount",
            "docs": [
              "Quote units the launcher deposits for the locked dev buy (0 = none)."
            ],
            "type": "u64"
          },
          {
            "name": "devCliffSecs",
            "type": "i64"
          },
          {
            "name": "devVestingSecs",
            "type": "i64"
          },
          {
            "name": "milestones",
            "docs": [
              "0..=8; must be empty for quote kinds 2 and 3."
            ],
            "type": {
              "vec": {
                "defined": {
                  "name": "milestoneArgs"
                }
              }
            }
          },
          {
            "name": "milestoneConfirmSecs",
            "type": "i64"
          },
          {
            "name": "sniperWindowSlots",
            "docs": [
              "F3. 0 = no early-buy rule. Otherwise how many slots from the coin's",
              "first the rule covers, at most MAX_SNIPER_WINDOW_SLOTS. Immutable, and",
              "recorded only: no on-chain code acts on it, the keeper applies it."
            ],
            "type": "u8"
          },
          {
            "name": "devVestStart",
            "docs": [
              "F6. 0 = the dev lock's clock starts at the dev buy (version 2's",
              "behaviour). 1 = it starts at the graduation latch. Immutable."
            ],
            "type": "u8"
          },
          {
            "name": "trialSecs",
            "docs": [
              "F5. 0 = no hold. Otherwise how long the creator's own fee share is held",
              "before it can be collected at all. Immutable."
            ],
            "type": "u32"
          }
        ]
      }
    },
    {
      "name": "initializePlatformArgs",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "guardian",
            "docs": [
              "Independent veto key for rewards epochs; must differ from the admin",
              "and from the rewards authority."
            ],
            "type": "pubkey"
          },
          {
            "name": "treasury",
            "type": "pubkey"
          },
          {
            "name": "rewardsAuthority",
            "type": "pubkey"
          },
          {
            "name": "platformFeeBps",
            "type": "u16"
          },
          {
            "name": "minClaimWindowSecs",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "marketObserved",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "slot",
            "type": "u64"
          },
          {
            "name": "ts",
            "type": "i64"
          },
          {
            "name": "marketCap",
            "type": "u64"
          },
          {
            "name": "depth",
            "type": "u64"
          },
          {
            "name": "onPool",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "milestone",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "threshold",
            "docs": [
              "Market cap in quote units (price x fixed 1e15 supply)."
            ],
            "type": "u64"
          },
          {
            "name": "reserveReleaseBps",
            "docs": [
              "F4: share of ALL reserve fees, cumulative."
            ],
            "type": "u16"
          },
          {
            "name": "devReleaseBps",
            "docs": [
              "F5: share of dev_locked_tokens, at most 2_500."
            ],
            "type": "u16"
          },
          {
            "name": "firedAt",
            "docs": [
              "0 = not fired."
            ],
            "type": "i64"
          },
          {
            "name": "firedSlot",
            "type": "u64"
          },
          {
            "name": "windowStartSlotAtFire",
            "type": "u64"
          },
          {
            "name": "goodAtFire",
            "type": "u16"
          },
          {
            "name": "badAtFire",
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "milestoneArgs",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "threshold",
            "type": "u64"
          },
          {
            "name": "reserveReleaseBps",
            "type": "u16"
          },
          {
            "name": "devReleaseBps",
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "milestoneArmed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "index",
            "type": "u8"
          },
          {
            "name": "threshold",
            "type": "u64"
          },
          {
            "name": "windowStartTs",
            "type": "i64"
          },
          {
            "name": "windowStartSlot",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "milestoneConfirmed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "index",
            "type": "u8"
          },
          {
            "name": "good",
            "type": "u16"
          },
          {
            "name": "bad",
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "milestoneDisarmed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "index",
            "type": "u8"
          },
          {
            "name": "reason",
            "docs": [
              "0 = more than 10% of intervals had a reading below, 1 = unwatched,",
              "2 = no reading within one interval of the window's end."
            ],
            "type": "u8"
          },
          {
            "name": "good",
            "type": "u16"
          },
          {
            "name": "bad",
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "milestoneFired",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "index",
            "type": "u8"
          },
          {
            "name": "threshold",
            "type": "u64"
          },
          {
            "name": "windowStartTs",
            "type": "i64"
          },
          {
            "name": "windowStartSlot",
            "type": "u64"
          },
          {
            "name": "good",
            "type": "u16"
          },
          {
            "name": "bad",
            "type": "u16"
          },
          {
            "name": "firedAt",
            "type": "i64"
          },
          {
            "name": "reserveReleased",
            "type": "u64"
          },
          {
            "name": "devTokensReleased",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "milestones",
      "docs": [
        "Milestone table (immutable) and trigger state. PDA: [\"milestones\", mint]."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vault",
            "type": "pubkey"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "count",
            "type": "u8"
          },
          {
            "name": "next",
            "docs": [
              "Index of the first milestone not fired."
            ],
            "type": "u8"
          },
          {
            "name": "confirmSecs",
            "type": "i64"
          },
          {
            "name": "intervals",
            "docs": [
              "N = confirm_secs / INTERVAL_SECS."
            ],
            "type": "u16"
          },
          {
            "name": "windowOpen",
            "type": "bool"
          },
          {
            "name": "ready",
            "docs": [
              "Window confirmed, waiting for fire_milestone."
            ],
            "type": "bool"
          },
          {
            "name": "windowStartTs",
            "type": "i64"
          },
          {
            "name": "windowStartSlot",
            "type": "u64"
          },
          {
            "name": "good",
            "type": "u16"
          },
          {
            "name": "bad",
            "type": "u16"
          },
          {
            "name": "curIdx",
            "type": "u16"
          },
          {
            "name": "curBad",
            "type": "bool"
          },
          {
            "name": "curFirstOkSlot",
            "docs": [
              "0 = no reading at or above the threshold yet in this interval."
            ],
            "type": "u64"
          },
          {
            "name": "curLastOkSlot",
            "type": "u64"
          },
          {
            "name": "curMin",
            "type": "u64"
          },
          {
            "name": "lastReadingTs",
            "type": "i64"
          },
          {
            "name": "lastDisarmTs",
            "type": "i64"
          },
          {
            "name": "items",
            "type": {
              "array": [
                {
                  "defined": {
                    "name": "milestone"
                  }
                },
                8
              ]
            }
          },
          {
            "name": "ring",
            "docs": [
              "Last 16 readings, for interfaces and audits; not used by the rules."
            ],
            "type": {
              "array": [
                {
                  "defined": {
                    "name": "observation"
                  }
                },
                16
              ]
            }
          },
          {
            "name": "ringHead",
            "type": "u8"
          },
          {
            "name": "devPending",
            "docs": [
              "F5: dev tokens each fired milestone released that no epoch has taken",
              "yet. A dev epoch names one milestone and can take at most this much.",
              "Sums to Vault.dev_dist_pending_tokens."
            ],
            "type": {
              "array": [
                "u64",
                8
              ]
            }
          }
        ]
      }
    },
    {
      "name": "observation",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "slot",
            "type": "u64"
          },
          {
            "name": "ts",
            "type": "i64"
          },
          {
            "name": "marketCap",
            "type": "u64"
          },
          {
            "name": "depth",
            "type": "u64"
          },
          {
            "name": "onPool",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "platform",
      "docs": [
        "Singleton platform configuration. PDA: [\"platform\"]."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "treasury",
            "docs": [
              "Receives the platform fee bucket of every vault (pay_platform)."
            ],
            "type": "pubkey"
          },
          {
            "name": "rewardsAuthority",
            "docs": [
              "The only key allowed to post merkle roots (fee rewards and dev-token",
              "releases) and to run sampling periods. TRUSTED: the program cannot",
              "check that a root matches real token holdings."
            ],
            "type": "pubkey"
          },
          {
            "name": "platformFeeBps",
            "docs": [
              "Fee for vaults created from now on. Existing vaults keep their snapshot."
            ],
            "type": "u16"
          },
          {
            "name": "minClaimWindowSecs",
            "docs": [
              "Shortest claim window a rewards epoch may have."
            ],
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "pendingAdmin",
            "docs": [
              "Set by update_platform; becomes admin only when it signs accept_admin."
            ],
            "type": "pubkey"
          },
          {
            "name": "guardian",
            "docs": [
              "Independent veto key. Only the guardian itself can replace it."
            ],
            "type": "pubkey"
          },
          {
            "name": "pendingRewardsAuthority",
            "type": "pubkey"
          },
          {
            "name": "rewardsAuthorityEffectiveAt",
            "type": "i64"
          },
          {
            "name": "allowedQuoteKinds",
            "docs": [
              "Bit 0 SOL (always on), bit 1 USDC, bit 2 quote-control SPL mint,",
              "bit 3 pump.fun coin. Checked in init_vault only."
            ],
            "type": "u8"
          },
          {
            "name": "reserved",
            "type": {
              "array": [
                "u8",
                63
              ]
            }
          }
        ]
      }
    },
    {
      "name": "platformInitialized",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "guardian",
            "type": "pubkey"
          },
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "treasury",
            "type": "pubkey"
          },
          {
            "name": "rewardsAuthority",
            "type": "pubkey"
          },
          {
            "name": "platformFeeBps",
            "type": "u16"
          },
          {
            "name": "minClaimWindowSecs",
            "type": "i64"
          },
          {
            "name": "allowedQuoteKinds",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "platformPaid",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "treasury",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "platformUpdated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "pendingAdmin",
            "type": "pubkey"
          },
          {
            "name": "guardian",
            "type": "pubkey"
          },
          {
            "name": "treasury",
            "type": "pubkey"
          },
          {
            "name": "rewardsAuthority",
            "type": "pubkey"
          },
          {
            "name": "pendingRewardsAuthority",
            "type": "pubkey"
          },
          {
            "name": "rewardsAuthorityEffectiveAt",
            "type": "i64"
          },
          {
            "name": "platformFeeBps",
            "type": "u16"
          },
          {
            "name": "minClaimWindowSecs",
            "type": "i64"
          },
          {
            "name": "allowedQuoteKinds",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "rentRefunded",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "payer",
            "type": "pubkey"
          },
          {
            "name": "lamports",
            "type": "u64"
          },
          {
            "name": "rentPrepaidLeft",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "reserveReleased",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "reason",
            "docs": [
              "0..=7 milestone index, 254 = deadline, 255 = detached."
            ],
            "type": "u8"
          },
          {
            "name": "reserveCumBps",
            "type": "u16"
          },
          {
            "name": "reserveLeft",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "rewardClaimed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "epochId",
            "type": "u64"
          },
          {
            "name": "index",
            "type": "u32"
          },
          {
            "name": "holder",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "rewardEpoch",
      "docs": [
        "One merkle distribution. Fee rewards: PDA [\"epoch\", vault, id u64 LE],",
        "asset 0 (quote). Dev tokens: PDA [\"dev_epoch\", vault, id u64 LE], asset 1",
        "(the coin). The two never share an address, so a leaf of one can never be",
        "claimed in the other."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vault",
            "type": "pubkey"
          },
          {
            "name": "epochId",
            "type": "u64"
          },
          {
            "name": "merkleRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "totalAmount",
            "type": "u64"
          },
          {
            "name": "claimedAmount",
            "type": "u64"
          },
          {
            "name": "numLeaves",
            "type": "u32"
          },
          {
            "name": "claimedCount",
            "type": "u32"
          },
          {
            "name": "postedAt",
            "type": "i64"
          },
          {
            "name": "claimStart",
            "docs": [
              "Claims are rejected before this time (challenge delay after posting)."
            ],
            "type": "i64"
          },
          {
            "name": "expiresAt",
            "type": "i64"
          },
          {
            "name": "minLeafAmount",
            "type": "u64"
          },
          {
            "name": "payer",
            "docs": [
              "Paid the account's rent; gets it back when the epoch is closed."
            ],
            "type": "pubkey"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "asset",
            "docs": [
              "0 quote (fee rewards), 1 coin (dev tokens)."
            ],
            "type": "u8"
          },
          {
            "name": "commitment",
            "docs": [
              "keccak of the published epoch file."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "weighting",
            "docs": [
              "The vault's loyalty_mode when posted."
            ],
            "type": "u8"
          },
          {
            "name": "milestoneIndex",
            "docs": [
              "Dev epochs: the fired milestone this epoch pays."
            ],
            "type": "u8"
          },
          {
            "name": "claimedBitmap",
            "docs": [
              "One bit per leaf index."
            ],
            "type": "bytes"
          }
        ]
      }
    },
    {
      "name": "rewardsEpochCancelled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "epochId",
            "type": "u64"
          },
          {
            "name": "claimedAmount",
            "type": "u64"
          },
          {
            "name": "returnedAmount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "rewardsEpochExpired",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "epochId",
            "type": "u64"
          },
          {
            "name": "claimedAmount",
            "type": "u64"
          },
          {
            "name": "returnedAmount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "rewardsEpochPosted",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "epoch",
            "type": "pubkey"
          },
          {
            "name": "epochId",
            "type": "u64"
          },
          {
            "name": "merkleRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "totalAmount",
            "type": "u64"
          },
          {
            "name": "numLeaves",
            "type": "u32"
          },
          {
            "name": "claimStart",
            "type": "i64"
          },
          {
            "name": "expiresAt",
            "type": "i64"
          },
          {
            "name": "minLeafAmount",
            "type": "u64"
          },
          {
            "name": "commitment",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "weighting",
            "type": "u8"
          },
          {
            "name": "asset",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "rulesArgs",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "creatorWallet",
            "docs": [
              "Receives vested dev tokens."
            ],
            "type": "pubkey"
          },
          {
            "name": "splits",
            "docs": [
              "[0] while on the bonding curve, [1] after graduation."
            ],
            "type": {
              "array": [
                {
                  "defined": {
                    "name": "split"
                  }
                },
                2
              ]
            }
          },
          {
            "name": "teamBps",
            "docs": [
              "1..=8 shares of the creator share, summing to 10_000. The wallets are",
              "the instruction's remaining accounts, in the same order."
            ],
            "type": {
              "vec": "u16"
            }
          },
          {
            "name": "buybackMaxSpend",
            "docs": [
              "Quote units."
            ],
            "type": "u64"
          },
          {
            "name": "buybackMinIntervalSecs",
            "type": "i64"
          },
          {
            "name": "buybackMaxSlippageBps",
            "type": "u16"
          },
          {
            "name": "loyaltyMode",
            "type": "u8"
          },
          {
            "name": "loyaltyBoostBps",
            "type": "u16"
          },
          {
            "name": "loyaltyLookbackSecs",
            "type": "i64"
          },
          {
            "name": "minEligibleBalance",
            "type": "u64"
          },
          {
            "name": "reserveDeadlineTs",
            "type": "i64"
          },
          {
            "name": "rewardsStallSecs",
            "docs": [
              "F1. 0 = no stall fallback. Otherwise the period after which anyone may",
              "send the holder bucket to buy and burn, and burn a stalled dev tranche.",
              "Changing it (switching it on included) restarts both clocks, so every",
              "change costs a full period of notice."
            ],
            "type": "u32"
          },
          {
            "name": "lock",
            "docs": [
              "true = the rules can never be changed again."
            ],
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "rulesUpdated",
      "docs": [
        "Carries the whole rule set, the team list included (spec: TeamUpdated)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "creatorWallet",
            "type": "pubkey"
          },
          {
            "name": "splits",
            "type": {
              "array": [
                {
                  "defined": {
                    "name": "split"
                  }
                },
                2
              ]
            }
          },
          {
            "name": "team",
            "type": {
              "vec": {
                "defined": {
                  "name": "teamMember"
                }
              }
            }
          },
          {
            "name": "buybackMaxSpend",
            "type": "u64"
          },
          {
            "name": "buybackMinIntervalSecs",
            "type": "i64"
          },
          {
            "name": "buybackMaxSlippageBps",
            "type": "u16"
          },
          {
            "name": "loyaltyMode",
            "type": "u8"
          },
          {
            "name": "loyaltyBoostBps",
            "type": "u16"
          },
          {
            "name": "loyaltyLookbackSecs",
            "type": "i64"
          },
          {
            "name": "minEligibleBalance",
            "type": "u64"
          },
          {
            "name": "reserveDeadlineTs",
            "type": "i64"
          },
          {
            "name": "locked",
            "type": "bool"
          },
          {
            "name": "rewardsStallSecs",
            "type": "u32"
          }
        ]
      }
    },
    {
      "name": "samplesAbandoned",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "index",
            "type": "u64"
          },
          {
            "name": "startSlot",
            "type": "u64"
          },
          {
            "name": "periodSlots",
            "type": "u64"
          },
          {
            "name": "by",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "samplesCommitted",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "index",
            "type": "u64"
          },
          {
            "name": "commitment",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "startSlot",
            "type": "u64"
          },
          {
            "name": "periodSlots",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "samplesRevealed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "index",
            "type": "u64"
          },
          {
            "name": "seed",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "startSlot",
            "type": "u64"
          },
          {
            "name": "periodSlots",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "split",
      "docs": [
        "One fee split. Sums to 10_000 of what is left after the platform fee."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "buybackBps",
            "type": "u16"
          },
          {
            "name": "holdersBps",
            "type": "u16"
          },
          {
            "name": "creatorBps",
            "type": "u16"
          },
          {
            "name": "reserveBps",
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "stalledDevTokensBurned",
      "docs": [
        "F1: a fired dev tranche nobody ever shared out was burned."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "milestoneIndex",
            "type": "u8"
          },
          {
            "name": "tokens",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "stalledRewardsReleased",
      "docs": [
        "F1: the holder bucket sat due for a whole stall period, so it was bought",
        "and burned instead. Rounds already posted are untouched."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "dueSince",
            "type": "i64"
          },
          {
            "name": "stallSecs",
            "type": "u32"
          }
        ]
      }
    },
    {
      "name": "teamMember",
      "docs": [
        "One team wallet and its share of the creator share. Shares sum to 10_000."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "wallet",
            "type": "pubkey"
          },
          {
            "name": "bps",
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "teamMemberPaid",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "index",
            "type": "u8"
          },
          {
            "name": "wallet",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "trialCommitted",
      "docs": [
        "F5: the creator collected the held share into the team's balances."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "released",
            "type": "u64"
          },
          {
            "name": "teamLen",
            "type": "u8"
          },
          {
            "name": "at",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "trialForfeited",
      "docs": [
        "F5: the held share went to buy and burn, and the rules are locked."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "reason",
            "docs": [
              "0 = the creator walked away, 1 = the window lapsed."
            ],
            "type": "u8"
          },
          {
            "name": "at",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "trialStarted",
      "docs": [
        "F5: the hold started at binding."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "endTs",
            "type": "i64"
          },
          {
            "name": "commitByTs",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "updatePlatformArgs",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "newAdmin",
            "docs": [
              "Proposes a new admin; it takes over only by signing accept_admin."
            ],
            "type": {
              "option": "pubkey"
            }
          },
          {
            "name": "treasury",
            "type": {
              "option": "pubkey"
            }
          },
          {
            "name": "rewardsAuthority",
            "docs": [
              "Proposes a new rewards authority; it takes over only through",
              "apply_rewards_authority after REWARDS_AUTHORITY_TIMELOCK_SECS."
            ],
            "type": {
              "option": "pubkey"
            }
          },
          {
            "name": "platformFeeBps",
            "type": {
              "option": "u16"
            }
          },
          {
            "name": "minClaimWindowSecs",
            "type": {
              "option": "i64"
            }
          },
          {
            "name": "allowedQuoteKinds",
            "docs": [
              "Which quote kinds NEW vaults may use (bit 1 USDC, bit 2 quote-control",
              "mint, bit 3 pump.fun coin; SOL is always allowed)."
            ],
            "type": {
              "option": "u8"
            }
          }
        ]
      }
    },
    {
      "name": "vault",
      "docs": [
        "Per-coin rules and accounting. PDA: [\"vault\", mint].",
        "",
        "Every amount is in quote units (lamports for a SOL coin). SOL sits on the",
        "inbox PDA [\"inbox\", mint]; a token quote sits in the inbox's associated",
        "token account for `quote_mint`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "authority",
            "docs": [
              "The launcher. May change rules until `locked`, runs the dev buy."
            ],
            "type": "pubkey"
          },
          {
            "name": "creatorWallet",
            "docs": [
              "Receives vested dev tokens only (fees go to `team`)."
            ],
            "type": "pubkey"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "inboxBump",
            "type": "u8"
          },
          {
            "name": "createdAt",
            "type": "i64"
          },
          {
            "name": "active",
            "docs": [
              "True once the program has checked the coin pump.fun created."
            ],
            "type": "bool"
          },
          {
            "name": "locked",
            "docs": [
              "Once true the rules can never change again."
            ],
            "type": "bool"
          },
          {
            "name": "quoteMint",
            "type": "pubkey"
          },
          {
            "name": "quoteTokenProgram",
            "type": "pubkey"
          },
          {
            "name": "quoteKind",
            "type": "u8"
          },
          {
            "name": "quoteDecimals",
            "type": "u8"
          },
          {
            "name": "seed",
            "docs": [
              "Curve's initial_virtual_quote_reserves, read at binding."
            ],
            "type": "u64"
          },
          {
            "name": "gradCap",
            "docs": [
              "Milestone reading at which the curve completes, computed at binding."
            ],
            "type": "u64"
          },
          {
            "name": "pumpCreatorFeeBpsAtLaunch",
            "docs": [
              "Curve's own creator rate at binding (0 = schedule). A record only."
            ],
            "type": "u16"
          },
          {
            "name": "rentPrepaidLamports",
            "docs": [
              "Kinds 2 and 3: what is left of the launcher's rent prepayment."
            ],
            "type": "u64"
          },
          {
            "name": "platformFeeBps",
            "type": "u16"
          },
          {
            "name": "splits",
            "docs": [
              "[0] while on the bonding curve, [1] after the graduation latch."
            ],
            "type": {
              "array": [
                {
                  "defined": {
                    "name": "split"
                  }
                },
                2
              ]
            }
          },
          {
            "name": "team",
            "type": {
              "array": [
                {
                  "defined": {
                    "name": "teamMember"
                  }
                },
                8
              ]
            }
          },
          {
            "name": "teamLen",
            "type": "u8"
          },
          {
            "name": "buybackMaxSpend",
            "type": "u64"
          },
          {
            "name": "buybackMinIntervalSecs",
            "type": "i64"
          },
          {
            "name": "buybackMaxSlippageBps",
            "type": "u16"
          },
          {
            "name": "loyaltyMode",
            "type": "u8"
          },
          {
            "name": "loyaltyBoostBps",
            "type": "u16"
          },
          {
            "name": "loyaltyLookbackSecs",
            "type": "i64"
          },
          {
            "name": "minEligibleBalance",
            "type": "u64"
          },
          {
            "name": "reserveDeadlineTs",
            "type": "i64"
          },
          {
            "name": "graduated",
            "type": "bool"
          },
          {
            "name": "graduatedAt",
            "type": "i64"
          },
          {
            "name": "graduatedSlot",
            "type": "u64"
          },
          {
            "name": "completionNotedAt",
            "type": "i64"
          },
          {
            "name": "detachedAt",
            "docs": [
              "0 = attached. Latch: pump.fun redirected the coin's creator fees."
            ],
            "type": "i64"
          },
          {
            "name": "buybackAmount",
            "type": "u64"
          },
          {
            "name": "rewardsAmount",
            "type": "u64"
          },
          {
            "name": "rewardsReservedAmount",
            "type": "u64"
          },
          {
            "name": "platformAmount",
            "type": "u64"
          },
          {
            "name": "devBuyPendingAmount",
            "type": "u64"
          },
          {
            "name": "reserveAmount",
            "type": "u64"
          },
          {
            "name": "reserveCumBps",
            "type": "u16"
          },
          {
            "name": "teamOwed",
            "type": {
              "array": [
                "u64",
                8
              ]
            }
          },
          {
            "name": "totalCollected",
            "type": "u64"
          },
          {
            "name": "totalBuybackSpent",
            "type": "u64"
          },
          {
            "name": "totalTokensBurned",
            "docs": [
              "Burns the vault made (buybacks and expired dev epochs)."
            ],
            "type": "u64"
          },
          {
            "name": "totalRewardsClaimed",
            "type": "u64"
          },
          {
            "name": "totalTeamPaid",
            "type": "u64"
          },
          {
            "name": "totalPlatformPaid",
            "type": "u64"
          },
          {
            "name": "totalReserveBooked",
            "type": "u64"
          },
          {
            "name": "totalReserveReleased",
            "type": "u64"
          },
          {
            "name": "lastBuybackTs",
            "type": "i64"
          },
          {
            "name": "nextEpoch",
            "type": "u64"
          },
          {
            "name": "lastEpochPostedAt",
            "type": "i64"
          },
          {
            "name": "devCliffSecs",
            "type": "i64"
          },
          {
            "name": "devVestingSecs",
            "type": "i64"
          },
          {
            "name": "devBuyDone",
            "type": "bool"
          },
          {
            "name": "devLockStartTs",
            "type": "i64"
          },
          {
            "name": "devLockedTokens",
            "type": "u64"
          },
          {
            "name": "devReleasedTokens",
            "docs": [
              "What went to the creator."
            ],
            "type": "u64"
          },
          {
            "name": "devHasShares",
            "type": "bool"
          },
          {
            "name": "devHolderAllocTokens",
            "type": "u64"
          },
          {
            "name": "devDistPendingTokens",
            "type": "u64"
          },
          {
            "name": "devDistReservedTokens",
            "type": "u64"
          },
          {
            "name": "devDistClaimedTokens",
            "type": "u64"
          },
          {
            "name": "devDistBurnedTokens",
            "type": "u64"
          },
          {
            "name": "nextDevEpoch",
            "type": "u64"
          },
          {
            "name": "lastDevEpochPostedAt",
            "type": "i64"
          },
          {
            "name": "sampleCommitment",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "samplePeriodIndex",
            "type": "u64"
          },
          {
            "name": "samplePeriodStartSlot",
            "type": "u64"
          },
          {
            "name": "samplePeriodSlots",
            "type": "u64"
          },
          {
            "name": "samplePeriodsRevealed",
            "type": "u64"
          },
          {
            "name": "lastRevealedEndSlot",
            "type": "u64"
          },
          {
            "name": "hasMilestones",
            "type": "bool"
          },
          {
            "name": "msFirstThreshold",
            "type": "u64"
          },
          {
            "name": "msMinDevThreshold",
            "docs": [
              "Lowest threshold among milestones with a dev share (0 = none)."
            ],
            "type": "u64"
          },
          {
            "name": "rewardsStallSecs",
            "docs": [
              "958. F1. 0 = no stall fallback. Else MIN..=MAX_REWARDS_STALL_SECS."
            ],
            "type": "u32"
          },
          {
            "name": "rewardsDueSince",
            "docs": [
              "962. F1. When the holder bucket became due. 0 = not due."
            ],
            "type": "i64"
          },
          {
            "name": "sniperWindowSlots",
            "docs": [
              "970. F3. 0 = no rule. Else 1..=MAX_SNIPER_WINDOW_SLOTS. Immutable.",
              "Recorded for everyone to read; no on-chain code acts on it."
            ],
            "type": "u8"
          },
          {
            "name": "devVestStart",
            "docs": [
              "971. F6. 0 = clock at the dev buy. 1 = at the graduation latch. Immutable."
            ],
            "type": "u8"
          },
          {
            "name": "trialSecs",
            "docs": [
              "972. F5. 0 = off. Else MIN..=MAX_TRIAL_SECS. Immutable."
            ],
            "type": "u32"
          },
          {
            "name": "trialState",
            "docs": [
              "976. F5. 0 off or not started, 1 running, 2 collected, 3 walked away,",
              "4 lapsed."
            ],
            "type": "u8"
          },
          {
            "name": "trialEndTs",
            "docs": [
              "977. F5. Set at binding, not at init: a vault made early cannot shorten",
              "its own hold."
            ],
            "type": "i64"
          },
          {
            "name": "trialEscrowAmount",
            "docs": [
              "985. F5. A bucket, in quote units. Part of accounted()."
            ],
            "type": "u64"
          },
          {
            "name": "heldExpired",
            "docs": [
              "993. F7. Bit i: slot i's claim link expired, so its share books to the",
              "buyback bucket from then on."
            ],
            "type": "u8"
          },
          {
            "name": "stallAnchorTs",
            "docs": [
              "994. F1. Notice anchor: the last time the stall period changed or a dev",
              "round was cancelled. A returned tranche cannot be burned at once."
            ],
            "type": "i64"
          },
          {
            "name": "reserved",
            "docs": [
              "1002. Held back: F4 18 bytes, F8 1, 1 spare. Append in that order."
            ],
            "type": {
              "array": [
                "u8",
                20
              ]
            }
          }
        ]
      }
    },
    {
      "name": "vaultActivated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "vault",
            "type": "pubkey"
          },
          {
            "name": "inbox",
            "type": "pubkey"
          },
          {
            "name": "quoteMint",
            "type": "pubkey"
          },
          {
            "name": "quoteKind",
            "type": "u8"
          },
          {
            "name": "quoteDecimals",
            "type": "u8"
          },
          {
            "name": "seed",
            "type": "u64"
          },
          {
            "name": "gradCap",
            "type": "u64"
          },
          {
            "name": "pumpCreatorFeeBpsAtLaunch",
            "docs": [
              "The curve's own creator rate when the vault was bound. pump.fun can",
              "change what is actually charged."
            ],
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "vaultClosed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "refundedLamports",
            "type": "u64"
          },
          {
            "name": "refundedQuoteTokens",
            "type": "u64"
          },
          {
            "name": "leftLamports",
            "docs": [
              "Left on the inbox for ever (creator fees pump.fun paid a vault that",
              "never bound): never the launcher's to take."
            ],
            "type": "u64"
          },
          {
            "name": "leftQuoteTokens",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "vaultDetached",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "creatorNow",
            "type": "pubkey"
          },
          {
            "name": "isHolderReward",
            "type": "bool"
          },
          {
            "name": "at",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "vaultInitialized",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "vault",
            "type": "pubkey"
          },
          {
            "name": "inbox",
            "type": "pubkey"
          },
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "creatorWallet",
            "type": "pubkey"
          },
          {
            "name": "platformFeeBps",
            "type": "u16"
          },
          {
            "name": "quoteMint",
            "type": "pubkey"
          },
          {
            "name": "quoteKind",
            "type": "u8"
          },
          {
            "name": "splits",
            "type": {
              "array": [
                {
                  "defined": {
                    "name": "split"
                  }
                },
                2
              ]
            }
          },
          {
            "name": "team",
            "type": {
              "vec": {
                "defined": {
                  "name": "teamMember"
                }
              }
            }
          },
          {
            "name": "buybackMaxSpend",
            "type": "u64"
          },
          {
            "name": "buybackMinIntervalSecs",
            "type": "i64"
          },
          {
            "name": "buybackMaxSlippageBps",
            "type": "u16"
          },
          {
            "name": "loyaltyMode",
            "type": "u8"
          },
          {
            "name": "loyaltyBoostBps",
            "type": "u16"
          },
          {
            "name": "loyaltyLookbackSecs",
            "type": "i64"
          },
          {
            "name": "minEligibleBalance",
            "type": "u64"
          },
          {
            "name": "reserveDeadlineTs",
            "type": "i64"
          },
          {
            "name": "locked",
            "type": "bool"
          },
          {
            "name": "devBuyAmount",
            "type": "u64"
          },
          {
            "name": "devCliffSecs",
            "type": "i64"
          },
          {
            "name": "devVestingSecs",
            "type": "i64"
          },
          {
            "name": "devHasShares",
            "type": "bool"
          },
          {
            "name": "milestoneCount",
            "type": "u8"
          },
          {
            "name": "milestoneConfirmSecs",
            "type": "i64"
          },
          {
            "name": "rentPrepaidLamports",
            "type": "u64"
          },
          {
            "name": "rewardsStallSecs",
            "type": "u32"
          },
          {
            "name": "sniperWindowSlots",
            "type": "u8"
          },
          {
            "name": "devVestStart",
            "type": "u8"
          },
          {
            "name": "trialSecs",
            "type": "u32"
          }
        ]
      }
    }
  ]
};
