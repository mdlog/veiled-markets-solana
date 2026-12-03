/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/veiled.json`.
 */
export type Veiled = {
  "address": "DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i",
  "metadata": {
    "name": "veiled",
    "version": "0.2.0",
    "spec": "0.1.0",
    "description": "Veiled Markets on Solana: private positions on pm-AMM prediction markets"
  },
  "instructions": [
    {
      "name": "acceptAdmin",
      "docs": [
        "Admin transfer, step 2: signed by the proposed admin."
      ],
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
          "name": "newAdmin",
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "address": "2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm"
        }
      ],
      "args": []
    },
    {
      "name": "advanceTree",
      "docs": [
        "Anyone: one step of creating tree `id` (bootstrap `id = 0`, or `active + 1` once the active tree has at most",
        "`ROLLOVER_MARGIN` free leaves). Send 7 calls in one transaction; the last one makes tree `id` active."
      ],
      "discriminator": [
        138,
        223,
        135,
        148,
        214,
        73,
        170,
        206
      ],
      "accounts": [
        {
          "name": "payer",
          "docs": [
            "Pays the new tree's rent."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "address": "2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm"
        },
        {
          "name": "tree",
          "docs": [
            "`[\"tree\", 0]` itself and is not read."
          ],
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  116,
                  114,
                  101,
                  101
                ]
              },
              {
                "kind": "arg",
                "path": "id.saturatingSub1"
              }
            ]
          }
        },
        {
          "name": "nextTree",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  116,
                  114,
                  101,
                  101
                ]
              },
              {
                "kind": "arg",
                "path": "id"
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
          "name": "id",
          "type": "u32"
        }
      ]
    },
    {
      "name": "applyConfig",
      "docs": [
        "Admin: apply the pending change once its timelock has passed."
      ],
      "discriminator": [
        121,
        42,
        53,
        8,
        51,
        150,
        105,
        249
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "address": "2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm"
        }
      ],
      "args": []
    },
    {
      "name": "cancelConfig",
      "docs": [
        "Admin: drop the pending change."
      ],
      "discriminator": [
        91,
        124,
        207,
        75,
        179,
        108,
        227,
        13
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "address": "2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm"
        }
      ],
      "args": []
    },
    {
      "name": "createCuratedMarket",
      "docs": [
        "Admin: create a pm-AMM market owned by the Authority PDA, fund it from Treasury, register it as curated."
      ],
      "discriminator": [
        52,
        247,
        101,
        7,
        200,
        65,
        155,
        0
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "address": "2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm"
        },
        {
          "name": "authority",
          "writable": true,
          "address": "Fb5wScKZAejJq25W6miCmfwg1cfhgnRyrtBYiw5s97bW"
        },
        {
          "name": "treasuryUsdc",
          "writable": true,
          "address": "CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85"
        },
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "record",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  107,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "market"
              }
            ]
          }
        },
        {
          "name": "poolYes",
          "writable": true
        },
        {
          "name": "poolNo",
          "writable": true
        },
        {
          "name": "collateralMint"
        },
        {
          "name": "yesMint",
          "writable": true
        },
        {
          "name": "noMint",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true
        },
        {
          "name": "yesMetadata",
          "writable": true
        },
        {
          "name": "noMetadata",
          "writable": true
        },
        {
          "name": "lpPosition",
          "writable": true
        },
        {
          "name": "pmAmmProgram",
          "address": "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y"
        },
        {
          "name": "tokenMetadataProgram",
          "address": "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        },
        {
          "name": "rent",
          "address": "SysvarRent111111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "params",
          "type": {
            "defined": {
              "name": "curatedMarketParams"
            }
          }
        }
      ]
    },
    {
      "name": "deposit",
      "docs": [
        "Screened, capped public deposit: mints `P(1, 1, 0, amount, P(inner, origin(depositor)))`."
      ],
      "discriminator": [
        242,
        35,
        198,
        137,
        82,
        225,
        242,
        182
      ],
      "accounts": [
        {
          "name": "depositor",
          "docs": [
            "Signs the transfer, pays the Depositor PDA rent, and is the origin the note is bound to."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "address": "2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm"
        },
        {
          "name": "tree",
          "docs": [
            "The active tree (`id == config.active_tree`)."
          ],
          "writable": true
        },
        {
          "name": "depositorState",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  112
                ]
              },
              {
                "kind": "account",
                "path": "depositor"
              }
            ]
          }
        },
        {
          "name": "depositorUsdc",
          "writable": true
        },
        {
          "name": "poolUsdc",
          "writable": true,
          "address": "6SxNVxKNixcw3Lnz5RyT7jLkgwaTXs7Vx8p2WxKzcutU"
        },
        {
          "name": "instructions",
          "address": "Sysvar1nstructions1111111111111111111111111"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        },
        {
          "name": "eventAuthority"
        },
        {
          "name": "program"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        },
        {
          "name": "inner",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "memo",
          "type": "bytes"
        }
      ]
    },
    {
      "name": "initialize",
      "docs": [
        "Create Config, Pool USDC and Treasury USDC. Signer must be the program's upgrade authority; the verifying",
        "key's setup level must allow `params.cluster`. Tree 0 is then created by `advance_tree(0)` (7 calls)."
      ],
      "discriminator": [
        175,
        175,
        109,
        31,
        13,
        152,
        155,
        237
      ],
      "accounts": [
        {
          "name": "admin",
          "docs": [
            "Must be the program's upgrade authority (prevents a front-run `initialize` after deploy)."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "authority",
          "address": "Fb5wScKZAejJq25W6miCmfwg1cfhgnRyrtBYiw5s97bW"
        },
        {
          "name": "poolUsdc",
          "writable": true,
          "address": "6SxNVxKNixcw3Lnz5RyT7jLkgwaTXs7Vx8p2WxKzcutU"
        },
        {
          "name": "treasuryUsdc",
          "writable": true,
          "address": "CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85"
        },
        {
          "name": "usdcMint"
        },
        {
          "name": "daoUsdc"
        },
        {
          "name": "program",
          "address": "DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i"
        },
        {
          "name": "programData"
        },
        {
          "name": "pmAmmProgram",
          "address": "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "params",
          "type": {
            "defined": {
              "name": "initializeParams"
            }
          }
        }
      ]
    },
    {
      "name": "proposeAdmin",
      "docs": [
        "Admin transfer, step 1 (default pubkey cancels)."
      ],
      "discriminator": [
        121,
        214,
        199,
        212,
        87,
        39,
        117,
        234
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "address": "2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm"
        }
      ],
      "args": [
        {
          "name": "newAdmin",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "proposeConfig",
      "docs": [
        "Admin: schedule a change of the screening signer, attestation TTL or fee bounds after `CONFIG_TIMELOCK`."
      ],
      "discriminator": [
        163,
        247,
        238,
        160,
        236,
        129,
        153,
        160
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "address": "2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm"
        }
      ],
      "args": [
        {
          "name": "update",
          "type": {
            "defined": {
              "name": "timelockedUpdate"
            }
          }
        }
      ]
    },
    {
      "name": "registerMarket",
      "docs": [
        "Anyone: register a live pm-AMM binary market of the configured collateral. External markets start unlisted",
        "(the admin lists them); curated markets are listed at creation."
      ],
      "discriminator": [
        24,
        163,
        183,
        185,
        145,
        243,
        36,
        146
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "address": "2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm"
        },
        {
          "name": "market"
        },
        {
          "name": "record",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  107,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "market"
              }
            ]
          }
        },
        {
          "name": "poolYes",
          "writable": true
        },
        {
          "name": "poolNo",
          "writable": true
        },
        {
          "name": "yesMint"
        },
        {
          "name": "noMint"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "resolveCuratedMarket",
      "docs": [
        "Admin: resolve a curated market (1 = YES, 2 = NO) after its end time."
      ],
      "discriminator": [
        116,
        13,
        66,
        192,
        188,
        87,
        123,
        61
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "address": "2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm"
        },
        {
          "name": "record",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  107,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "market"
              }
            ]
          }
        },
        {
          "name": "authority",
          "address": "Fb5wScKZAejJq25W6miCmfwg1cfhgnRyrtBYiw5s97bW"
        },
        {
          "name": "pmAmmProgram",
          "address": "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y"
        },
        {
          "name": "market",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "side",
          "type": "u8"
        }
      ]
    },
    {
      "name": "setDepositsPaused",
      "docs": [
        "Guardian or admin: pause/unpause deposits. Trades, redemptions and withdrawals are never pausable."
      ],
      "discriminator": [
        160,
        98,
        241,
        200,
        54,
        132,
        77,
        203
      ],
      "accounts": [
        {
          "name": "signer",
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "address": "2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm"
        }
      ],
      "args": [
        {
          "name": "paused",
          "type": "bool"
        }
      ]
    },
    {
      "name": "setMarketListed",
      "docs": [
        "Admin: allow or stop new BUYs in a market."
      ],
      "discriminator": [
        135,
        93,
        189,
        149,
        67,
        109,
        92,
        112
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "address": "2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm"
        },
        {
          "name": "record",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  107,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "record.market",
                "account": "marketRecord"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "listed",
          "type": "bool"
        }
      ]
    },
    {
      "name": "settle",
      "docs": [
        "Anyone: after pm-AMM resolution, claim the pool's whole position in a market."
      ],
      "discriminator": [
        175,
        42,
        185,
        87,
        144,
        131,
        102,
        212
      ],
      "accounts": [
        {
          "name": "config",
          "address": "2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm"
        },
        {
          "name": "record",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  107,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "market"
              }
            ]
          }
        },
        {
          "name": "authority",
          "writable": true,
          "address": "Fb5wScKZAejJq25W6miCmfwg1cfhgnRyrtBYiw5s97bW"
        },
        {
          "name": "poolUsdc",
          "writable": true,
          "address": "6SxNVxKNixcw3Lnz5RyT7jLkgwaTXs7Vx8p2WxKzcutU"
        },
        {
          "name": "poolYes",
          "writable": true
        },
        {
          "name": "poolNo",
          "writable": true
        },
        {
          "name": "pmAmmProgram",
          "address": "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y"
        },
        {
          "name": "market"
        },
        {
          "name": "collateralMint"
        },
        {
          "name": "yesMint",
          "writable": true
        },
        {
          "name": "noMint",
          "writable": true
        },
        {
          "name": "marketVault",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "eventAuthority"
        },
        {
          "name": "program"
        }
      ],
      "args": []
    },
    {
      "name": "transact",
      "docs": [
        "One private action (BUY, SELL, REDEEM, WITHDRAW), submitted by a relayer with a spend_v2 proof."
      ],
      "discriminator": [
        217,
        149,
        130,
        143,
        221,
        52,
        252,
        119
      ],
      "accounts": [
        {
          "name": "relayer",
          "docs": [
            "Relayer: the only signer and fee payer; pays the two nullifier PDAs' rent."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "address": "2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm"
        },
        {
          "name": "tree",
          "docs": [
            "The active tree (`id == config.active_tree`): receives the new leaves."
          ],
          "writable": true
        },
        {
          "name": "inputTree",
          "docs": [
            "The tree `args.root` belongs to (`id == args.tree_id`); the same account as `tree` when that is the active one."
          ]
        },
        {
          "name": "nullifier1",
          "docs": [
            "means spent, so creation fails with `NullifierSpent` if it already exists."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  102
                ]
              },
              {
                "kind": "arg",
                "path": "nf1"
              }
            ]
          }
        },
        {
          "name": "nullifier2",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  110,
                  102
                ]
              },
              {
                "kind": "arg",
                "path": "nf2"
              }
            ]
          }
        },
        {
          "name": "authority",
          "writable": true,
          "address": "Fb5wScKZAejJq25W6miCmfwg1cfhgnRyrtBYiw5s97bW"
        },
        {
          "name": "poolUsdc",
          "writable": true,
          "address": "6SxNVxKNixcw3Lnz5RyT7jLkgwaTXs7Vx8p2WxKzcutU"
        },
        {
          "name": "treasuryUsdc",
          "writable": true,
          "address": "CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        },
        {
          "name": "record",
          "writable": true,
          "optional": true
        },
        {
          "name": "poolYes",
          "writable": true,
          "optional": true
        },
        {
          "name": "poolNo",
          "writable": true,
          "optional": true
        },
        {
          "name": "pmAmmProgram",
          "optional": true,
          "address": "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y"
        },
        {
          "name": "market",
          "writable": true,
          "optional": true
        },
        {
          "name": "collateralMint",
          "optional": true
        },
        {
          "name": "yesMint",
          "writable": true,
          "optional": true
        },
        {
          "name": "noMint",
          "writable": true,
          "optional": true
        },
        {
          "name": "marketVault",
          "writable": true,
          "optional": true
        },
        {
          "name": "daoUsdc",
          "writable": true,
          "optional": true
        },
        {
          "name": "creatorUsdc",
          "writable": true,
          "optional": true
        },
        {
          "name": "recipientUsdc",
          "writable": true,
          "optional": true
        },
        {
          "name": "instructions",
          "optional": true,
          "address": "Sysvar1nstructions1111111111111111111111111"
        },
        {
          "name": "venueMarket",
          "docs": [
            "venue program. Writable because the program marks it `mut` in the CPI (create writes it)."
          ],
          "writable": true,
          "optional": true
        },
        {
          "name": "venueProgram",
          "optional": true
        },
        {
          "name": "venueConfig",
          "docs": [
            "market's rent."
          ],
          "writable": true,
          "optional": true
        },
        {
          "name": "venueVault",
          "writable": true,
          "optional": true
        },
        {
          "name": "eventAuthority"
        },
        {
          "name": "program"
        }
      ],
      "args": [
        {
          "name": "nf1",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "nf2",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "args",
          "type": {
            "defined": {
              "name": "transactArgs"
            }
          }
        }
      ]
    },
    {
      "name": "updateConfig",
      "docs": [
        "Admin, immediate: guardian, deposit caps, TVL cap, max BUY share, DAO fee account."
      ],
      "discriminator": [
        29,
        158,
        252,
        191,
        10,
        83,
        219,
        99
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "address": "2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm"
        },
        {
          "name": "newDaoUsdc",
          "optional": true
        }
      ],
      "args": [
        {
          "name": "update",
          "type": {
            "defined": {
              "name": "configUpdate"
            }
          }
        }
      ]
    },
    {
      "name": "withdrawTreasury",
      "docs": [
        "Admin: move Treasury USDC (never Pool USDC)."
      ],
      "discriminator": [
        40,
        63,
        122,
        158,
        144,
        216,
        83,
        96
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "address": "2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm"
        },
        {
          "name": "authority",
          "address": "Fb5wScKZAejJq25W6miCmfwg1cfhgnRyrtBYiw5s97bW"
        },
        {
          "name": "treasuryUsdc",
          "writable": true,
          "address": "CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85"
        },
        {
          "name": "to",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "config",
      "discriminator": [
        155,
        12,
        170,
        224,
        30,
        250,
        204,
        130
      ]
    },
    {
      "name": "depositor",
      "discriminator": [
        219,
        74,
        92,
        245,
        101,
        149,
        45,
        97
      ]
    },
    {
      "name": "marketRecord",
      "discriminator": [
        94,
        211,
        91,
        230,
        184,
        177,
        170,
        100
      ]
    },
    {
      "name": "tree",
      "discriminator": [
        100,
        9,
        213,
        154,
        6,
        136,
        109,
        55
      ]
    }
  ],
  "events": [
    {
      "name": "configChanged",
      "discriminator": [
        147,
        25,
        86,
        98,
        98,
        77,
        78,
        192
      ]
    },
    {
      "name": "configProposed",
      "discriminator": [
        148,
        34,
        23,
        129,
        45,
        161,
        66,
        192
      ]
    },
    {
      "name": "deposited",
      "discriminator": [
        111,
        141,
        26,
        45,
        161,
        35,
        100,
        57
      ]
    },
    {
      "name": "leaves",
      "discriminator": [
        149,
        41,
        95,
        44,
        199,
        67,
        232,
        107
      ]
    },
    {
      "name": "marketRegistered",
      "discriminator": [
        242,
        192,
        131,
        54,
        137,
        236,
        116,
        90
      ]
    },
    {
      "name": "settled",
      "discriminator": [
        232,
        210,
        40,
        17,
        142,
        124,
        145,
        238
      ]
    },
    {
      "name": "treeAdvanced",
      "discriminator": [
        255,
        216,
        189,
        140,
        123,
        75,
        112,
        126
      ]
    },
    {
      "name": "withdrawn",
      "discriminator": [
        20,
        89,
        223,
        198,
        194,
        124,
        219,
        13
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "invalidProof",
      "msg": "Groth16 proof does not verify for the rebuilt public inputs"
    },
    {
      "code": 6001,
      "name": "hash",
      "msg": "Poseidon hash failed"
    },
    {
      "code": 6002,
      "name": "unknownRoot",
      "msg": "Root is not one of the last 2048 roots of the input tree"
    },
    {
      "code": 6003,
      "name": "duplicateNullifier",
      "msg": "nf1 and nf2 are equal"
    },
    {
      "code": 6004,
      "name": "notAFieldElement",
      "msg": "Value is not a canonical BN254 field element"
    },
    {
      "code": 6005,
      "name": "treeFull",
      "msg": "The tree is full"
    },
    {
      "code": 6006,
      "name": "expired",
      "msg": "valid_until has passed"
    },
    {
      "code": 6007,
      "name": "feeTooLow",
      "msg": "Relayer fee is below Config.min_fee"
    },
    {
      "code": 6008,
      "name": "badAction",
      "msg": "Unknown action"
    },
    {
      "code": 6009,
      "name": "badSide",
      "msg": "Side is not valid for this action"
    },
    {
      "code": 6010,
      "name": "badReveal",
      "msg": "reveal_origin / origin_out do not match the action"
    },
    {
      "code": 6011,
      "name": "wrongOrigin",
      "msg": "origin_out is not origin(recipient)"
    },
    {
      "code": 6012,
      "name": "badRecipient",
      "msg": "recipient must be zero unless the action is WITHDRAW"
    },
    {
      "code": 6013,
      "name": "amountTooSmall",
      "msg": "Amount is below the minimum for this action (out_amount > fee; deposit ≥ min_deposit)"
    },
    {
      "code": 6014,
      "name": "memoTooLong",
      "msg": "Memo is longer than 96 bytes"
    },
    {
      "code": 6015,
      "name": "badFeeRecipient",
      "msg": "The fee account must be Treasury USDC"
    },
    {
      "code": 6016,
      "name": "badMarket",
      "msg": "Account is not a pm-AMM market of the configured collateral"
    },
    {
      "code": 6017,
      "name": "marketMismatch",
      "msg": "Market account set does not match the market record"
    },
    {
      "code": 6018,
      "name": "missingMarketAccounts",
      "msg": "Market accounts are required for this action"
    },
    {
      "code": 6019,
      "name": "marketResolved",
      "msg": "Market is resolved"
    },
    {
      "code": 6020,
      "name": "marketEnded",
      "msg": "Market has ended"
    },
    {
      "code": 6021,
      "name": "notListed",
      "msg": "Market is not listed for new buys"
    },
    {
      "code": 6022,
      "name": "notResolved",
      "msg": "Market is not resolved yet"
    },
    {
      "code": 6023,
      "name": "alreadySettled",
      "msg": "Market is already settled"
    },
    {
      "code": 6024,
      "name": "losingSide",
      "msg": "Only the winning side can be redeemed"
    },
    {
      "code": 6025,
      "name": "notCurated",
      "msg": "Market is not curated by Veiled"
    },
    {
      "code": 6026,
      "name": "badCreatorAccount",
      "msg": "creator_usdc must be Treasury USDC for curated markets"
    },
    {
      "code": 6027,
      "name": "accountingMismatch",
      "msg": "Pool balances changed by an unexpected amount during the swap"
    },
    {
      "code": 6028,
      "name": "depositsPaused",
      "msg": "Deposits are paused"
    },
    {
      "code": 6029,
      "name": "badDepositAmount",
      "msg": "Amount is zero or above max_deposit"
    },
    {
      "code": 6030,
      "name": "walletCapExceeded",
      "msg": "Deposit would exceed the per-wallet 24 h cap"
    },
    {
      "code": 6031,
      "name": "tvlCapExceeded",
      "msg": "Deposit would take Pool USDC above tvl_cap"
    },
    {
      "code": 6032,
      "name": "missingAttestation",
      "msg": "A screening attestation (Ed25519 instruction) must immediately precede this instruction"
    },
    {
      "code": 6033,
      "name": "badAttestation",
      "msg": "Screening attestation is malformed or signed by the wrong key"
    },
    {
      "code": 6034,
      "name": "attestationSubjectMismatch",
      "msg": "Screening attestation is for another address or cluster"
    },
    {
      "code": 6035,
      "name": "attestationExpired",
      "msg": "Screening attestation has expired"
    },
    {
      "code": 6036,
      "name": "attestationTooLong",
      "msg": "Screening attestation validity exceeds attestation_max_ttl"
    },
    {
      "code": 6037,
      "name": "badTokenAccount",
      "msg": "Token account is not a USDC account of the expected owner"
    },
    {
      "code": 6038,
      "name": "notAdmin",
      "msg": "Signer is not the admin"
    },
    {
      "code": 6039,
      "name": "notGuardian",
      "msg": "Signer is not the guardian or the admin"
    },
    {
      "code": 6040,
      "name": "notPendingAdmin",
      "msg": "Signer is not the pending admin"
    },
    {
      "code": 6041,
      "name": "badConfig",
      "msg": "Invalid configuration value"
    },
    {
      "code": 6042,
      "name": "setupLevelNotAllowed",
      "msg": "This verifying key's setup level is not allowed on this cluster"
    },
    {
      "code": 6043,
      "name": "notUpgradeAuthority",
      "msg": "Signer is not the program's upgrade authority"
    },
    {
      "code": 6044,
      "name": "badDestination",
      "msg": "Destination cannot be a pool account"
    },
    {
      "code": 6045,
      "name": "overflow",
      "msg": "Arithmetic overflow"
    },
    {
      "code": 6046,
      "name": "accountInUse",
      "msg": "Account address already in use"
    },
    {
      "code": 6047,
      "name": "nullifierSpent",
      "msg": "Note already spent (nullifier exists)"
    },
    {
      "code": 6048,
      "name": "feeTooHigh",
      "msg": "Relayer fee is above Config.max_fee"
    },
    {
      "code": 6049,
      "name": "treeMismatch",
      "msg": "Tree account is not the expected tree (active tree, or the input tree named by tree_id)"
    },
    {
      "code": 6050,
      "name": "treeNotFull",
      "msg": "The active tree is not close enough to full to advance"
    },
    {
      "code": 6051,
      "name": "validityTooLong",
      "msg": "valid_until is more than MAX_VALID_FOR seconds ahead"
    },
    {
      "code": 6052,
      "name": "buyTooLarge",
      "msg": "BUY exceeds max_buy_bps of the market's liquidity"
    },
    {
      "code": 6053,
      "name": "noPendingConfig",
      "msg": "No configuration change is pending"
    },
    {
      "code": 6054,
      "name": "timelockNotExpired",
      "msg": "The configuration timelock has not expired"
    },
    {
      "code": 6055,
      "name": "badProofEncoding",
      "msg": "Proof is not three canonical compressed BN254 points"
    },
    {
      "code": 6056,
      "name": "badVenueAccount",
      "msg": "The venue account is not a market of the venue program"
    },
    {
      "code": 6057,
      "name": "badVenueProgram",
      "msg": "The venue program account is not the venue program"
    },
    {
      "code": 6058,
      "name": "badVenueReturn",
      "msg": "The venue returned no result, or one from another program"
    },
    {
      "code": 6059,
      "name": "venueMismatch",
      "msg": "The venue's result does not match the action's account movements"
    },
    {
      "code": 6060,
      "name": "zeroMintBlind",
      "msg": "The mint owner blind must not be zero"
    },
    {
      "code": 6061,
      "name": "badOutcomeCount",
      "msg": "Outcomes must be between 2 and 4"
    },
    {
      "code": 6062,
      "name": "parlayTicketMismatch",
      "msg": "The ticket account is not the PDA of these legs, outcomes and nf1"
    },
    {
      "code": 6063,
      "name": "evidenceItemMismatch",
      "msg": "The evidence item account is not the PDA of this market id and nf1"
    }
  ],
  "types": [
    {
      "name": "config",
      "docs": [
        "Global configuration, PDA `[\"config\"]`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "version",
            "type": "u8"
          },
          {
            "name": "cluster",
            "docs": [
              "1 devnet, 2 mainnet, 3 localnet. Immutable after `initialize`; selects `CONFIG_TIMELOCK`."
            ],
            "type": "u8"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "authorityBump",
            "type": "u8"
          },
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "pendingAdmin",
            "docs": [
              "Two-step admin transfer: set by `propose_admin`, cleared by `accept_admin`. Default = none."
            ],
            "type": "pubkey"
          },
          {
            "name": "guardian",
            "type": "pubkey"
          },
          {
            "name": "screeningSigner",
            "docs": [
              "Ed25519 public key whose signature makes a screening attestation (§7 A1/A3). Timelocked (F-04)."
            ],
            "type": "pubkey"
          },
          {
            "name": "usdcMint",
            "type": "pubkey"
          },
          {
            "name": "pmammProgram",
            "type": "pubkey"
          },
          {
            "name": "daoUsdc",
            "docs": [
              "pm-AMM DAO fee account for `usdc_mint` (for clients and the relayer's ALT; pm-AMM validates the one passed)."
            ],
            "type": "pubkey"
          },
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "poolUsdc",
            "type": "pubkey"
          },
          {
            "name": "treasuryUsdc",
            "docs": [
              "Receives every relayer fee (F-01) and curated markets' creator fees."
            ],
            "type": "pubkey"
          },
          {
            "name": "activeTree",
            "docs": [
              "Id of the tree new leaves are inserted into (`[\"tree\", active_tree LE]`; F-02)."
            ],
            "type": "u32"
          },
          {
            "name": "minFee",
            "docs": [
              "Smallest fee a private action may carry (micro-USDC). Timelocked."
            ],
            "type": "u64"
          },
          {
            "name": "maxFee",
            "docs": [
              "Largest fee a private action may carry: `min_fee ≤ max_fee ≤ MAX_FEE_CEILING`. Timelocked."
            ],
            "type": "u64"
          },
          {
            "name": "minDeposit",
            "docs": [
              "Smallest single deposit (micro-USDC; anti-dust, F-02/F-03)."
            ],
            "type": "u64"
          },
          {
            "name": "maxDeposit",
            "docs": [
              "Largest single deposit (micro-USDC)."
            ],
            "type": "u64"
          },
          {
            "name": "walletCap24h",
            "docs": [
              "Largest total a wallet may deposit per 24 h window (micro-USDC)."
            ],
            "type": "u64"
          },
          {
            "name": "tvlCap",
            "docs": [
              "Largest Pool USDC balance a deposit may produce (micro-USDC; F-06: checked against the live balance)."
            ],
            "type": "u64"
          },
          {
            "name": "maxBuyBps",
            "docs": [
              "A BUY may spend at most `max_buy_bps / 10_000` of the market vault's USDC (F-05)."
            ],
            "type": "u16"
          },
          {
            "name": "attestationMaxTtl",
            "docs": [
              "Longest validity a screening attestation may claim (`expires_at − now`), seconds. Timelocked."
            ],
            "type": "i64"
          },
          {
            "name": "depositsPaused",
            "type": "bool"
          },
          {
            "name": "pendingEta",
            "docs": [
              "`propose_config`'s change, applied by `apply_config` once `now ≥ pending_eta`. `pending_eta == 0` = none."
            ],
            "type": "i64"
          },
          {
            "name": "pending",
            "type": {
              "defined": {
                "name": "timelockedUpdate"
              }
            }
          }
        ]
      }
    },
    {
      "name": "configChanged",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "field",
            "type": "string"
          }
        ]
      }
    },
    {
      "name": "configProposed",
      "docs": [
        "`propose_config`: `update` takes effect at `eta` unless cancelled (§12 F-04)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "update",
            "type": {
              "defined": {
                "name": "timelockedUpdate"
              }
            }
          },
          {
            "name": "eta",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "configUpdate",
      "docs": [
        "Settings that change immediately (`None` leaves a field unchanged). Fees, the screening signer and the attestation",
        "TTL can block or tax exits, so they go through `propose_config` / `apply_config` instead (§12 F-04)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "guardian",
            "type": {
              "option": "pubkey"
            }
          },
          {
            "name": "minDeposit",
            "type": {
              "option": "u64"
            }
          },
          {
            "name": "maxDeposit",
            "type": {
              "option": "u64"
            }
          },
          {
            "name": "walletCap24h",
            "type": {
              "option": "u64"
            }
          },
          {
            "name": "tvlCap",
            "type": {
              "option": "u64"
            }
          },
          {
            "name": "maxBuyBps",
            "type": {
              "option": "u16"
            }
          },
          {
            "name": "daoUsdc",
            "docs": [
              "Requires the account `new_dao_usdc` (validated as the pm-AMM DAO's USDC account)."
            ],
            "type": {
              "option": "pubkey"
            }
          }
        ]
      }
    },
    {
      "name": "curatedMarketParams",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "marketId",
            "docs": [
              "pm-AMM market id (the market PDA is `[\"market\", id LE]` in pm-AMM); must be unused."
            ],
            "type": "u64"
          },
          {
            "name": "endTs",
            "type": "i64"
          },
          {
            "name": "name",
            "docs": [
              "Market title (pm-AMM limit: 64 bytes)."
            ],
            "type": "string"
          },
          {
            "name": "initialPriceBps",
            "type": "u16"
          },
          {
            "name": "liquidity",
            "docs": [
              "Treasury USDC moved into the market as liquidity (pm-AMM `deposit_liquidity`)."
            ],
            "type": "u64"
          },
          {
            "name": "authorityFunding",
            "docs": [
              "Lamports sent from the admin to the Authority PDA, which pays pm-AMM's rent for the new accounts."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "deposited",
      "docs": [
        "A public deposit inserted `(commitment, 0)` at `index` of tree `tree`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "tree",
            "type": "u32"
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
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "depositor",
            "type": "pubkey"
          },
          {
            "name": "memo",
            "type": "bytes"
          },
          {
            "name": "root",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "depositor",
      "docs": [
        "Per-wallet deposit window, PDA `[\"dep\", wallet]`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "windowStart",
            "type": "i64"
          },
          {
            "name": "amountInWindow",
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "initializeParams",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "cluster",
            "type": "u8"
          },
          {
            "name": "guardian",
            "type": "pubkey"
          },
          {
            "name": "screeningSigner",
            "type": "pubkey"
          },
          {
            "name": "minFee",
            "type": "u64"
          },
          {
            "name": "maxFee",
            "type": "u64"
          },
          {
            "name": "minDeposit",
            "type": "u64"
          },
          {
            "name": "maxDeposit",
            "type": "u64"
          },
          {
            "name": "walletCap24h",
            "type": "u64"
          },
          {
            "name": "tvlCap",
            "type": "u64"
          },
          {
            "name": "maxBuyBps",
            "type": "u16"
          },
          {
            "name": "attestationMaxTtl",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "leaves",
      "docs": [
        "A private action inserted `(left, right)` at `index` of tree `tree` (left = change, right = minted note; 0 for",
        "WITHDRAW). `memo_a` belongs to `left`, `memo_b` to `right`. The spent notes may be in another (older) tree."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "tree",
            "type": "u32"
          },
          {
            "name": "index",
            "type": "u64"
          },
          {
            "name": "nf1",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "nf2",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "left",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "right",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "action",
            "type": "u8"
          },
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "side",
            "type": "u8"
          },
          {
            "name": "mintedAmount",
            "type": "u64"
          },
          {
            "name": "root",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "memoA",
            "type": "bytes"
          },
          {
            "name": "memoB",
            "type": "bytes"
          }
        ]
      }
    },
    {
      "name": "marketRecord",
      "docs": [
        "One pm-AMM market the pool can trade, PDA `[\"mkt\", market]`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "marketId",
            "type": "u64"
          },
          {
            "name": "yesMint",
            "type": "pubkey"
          },
          {
            "name": "noMint",
            "type": "pubkey"
          },
          {
            "name": "poolYes",
            "docs": [
              "Pool outcome token accounts `[\"pos\", market, [side]]`, owner = Authority (closed by pm-AMM at settlement)."
            ],
            "type": "pubkey"
          },
          {
            "name": "poolNo",
            "type": "pubkey"
          },
          {
            "name": "curated",
            "docs": [
              "Created by Veiled (`market.authority` = Authority PDA): its creator fees go to Treasury."
            ],
            "type": "bool"
          },
          {
            "name": "listed",
            "docs": [
              "New BUYs allowed. SELL / REDEEM / WITHDRAW are never blocked."
            ],
            "type": "bool"
          },
          {
            "name": "settled",
            "docs": [
              "The pool's whole position was claimed (`claim_winnings`); per-note REDEEM is internal accounting after this."
            ],
            "type": "bool"
          },
          {
            "name": "winningSide",
            "docs": [
              "1 = YES, 2 = NO, 0 = not settled."
            ],
            "type": "u8"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "marketRegistered",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "marketId",
            "type": "u64"
          },
          {
            "name": "curated",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "settled",
      "docs": [
        "The pool's whole position in `market` was claimed; `amount` = USDC received."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "winningSide",
            "type": "u8"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "timelockedUpdate",
      "docs": [
        "Settings that can block or tax exits, so they change only after `CONFIG_TIMELOCK` (§12 F-04). `None` = unchanged."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "screeningSigner",
            "type": {
              "option": "pubkey"
            }
          },
          {
            "name": "attestationMaxTtl",
            "type": {
              "option": "i64"
            }
          },
          {
            "name": "minFee",
            "type": {
              "option": "u64"
            }
          },
          {
            "name": "maxFee",
            "type": {
              "option": "u64"
            }
          }
        ]
      }
    },
    {
      "name": "transactArgs",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "proof",
            "docs": [
              "Compressed Groth16 proof: A (negated, G1 32) || B (G2 64: x.c1 || x.c0) || C (G1 32), big-endian, flags in the",
              "top two bits of each point's first byte (0x80 = larger y, 0x40 = infinity, never accepted)."
            ],
            "type": {
              "array": [
                "u8",
                128
              ]
            }
          },
          {
            "name": "root",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "treeId",
            "docs": [
              "Tree the proof's `root` belongs to (the input tree; the new leaves go into the active tree)."
            ],
            "type": "u32"
          },
          {
            "name": "changeCommitment",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "outAmount",
            "docs": [
              "Amount released from the spent notes (USDC for BUY/WITHDRAW, shares for SELL/REDEEM)."
            ],
            "type": "u64"
          },
          {
            "name": "action",
            "type": "u8"
          },
          {
            "name": "side",
            "docs": [
              "1 YES, 2 NO; 0 for WITHDRAW."
            ],
            "type": "u8"
          },
          {
            "name": "minOutput",
            "docs": [
              "Slippage bound passed to pm-AMM (BUY: shares out; SELL: USDC out before the relayer fee)."
            ],
            "type": "u64"
          },
          {
            "name": "fee",
            "docs": [
              "Relayer fee in micro-USDC, paid to Treasury USDC (`min_fee ≤ fee ≤ max_fee`; F-01)."
            ],
            "type": "u64"
          },
          {
            "name": "mintOwnerBlind",
            "docs": [
              "Owner field of the note the program mints: `P(P(pk, mintBlinding), origin)`."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "revealOrigin",
            "type": "u8"
          },
          {
            "name": "originOut",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "validUntil",
            "docs": [
              "Unix time after which the proof can no longer be submitted (at most `MAX_VALID_FOR` ahead; I-07)."
            ],
            "type": "i64"
          },
          {
            "name": "recipient",
            "docs": [
              "WITHDRAW: wallet that receives the USDC; must be the notes' origin. Zero otherwise."
            ],
            "type": "pubkey"
          },
          {
            "name": "newMemo",
            "type": "bytes"
          },
          {
            "name": "changeMemo",
            "type": "bytes"
          }
        ]
      }
    },
    {
      "name": "tree",
      "docs": [
        "Incremental Poseidon Merkle tree, PDA `[\"tree\", id u32 LE]` (zero-copy, 66,880 bytes; F-02/F-03). Created and",
        "grown in `TREE_GROWTH_STEP` steps by `advance_tree`. Leaves are only emitted in events. A tree stops receiving",
        "leaves when the next one becomes active; its roots stay valid forever, so its notes remain spendable."
      ],
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "nextIndex",
            "docs": [
              "Index of the next leaf (always even: leaves are inserted in pairs)."
            ],
            "type": "u64"
          },
          {
            "name": "rootIndex",
            "docs": [
              "Slot of the newest root in `roots`."
            ],
            "type": "u64"
          },
          {
            "name": "id",
            "docs": [
              "This tree's id (= its PDA seed). Only `advance_tree` creates Tree accounts, always at `[\"tree\", id]`."
            ],
            "type": "u32"
          },
          {
            "name": "pad",
            "type": {
              "array": [
                "u8",
                4
              ]
            }
          },
          {
            "name": "filled",
            "docs": [
              "Left siblings on the frontier, per level."
            ],
            "type": {
              "array": [
                {
                  "array": [
                    "u8",
                    32
                  ]
                },
                20
              ]
            }
          },
          {
            "name": "zeros",
            "docs": [
              "`zeros[0] = 0`, `zeros[i+1] = P(zeros[i], zeros[i])`."
            ],
            "type": {
              "array": [
                {
                  "array": [
                    "u8",
                    32
                  ]
                },
                21
              ]
            }
          },
          {
            "name": "roots",
            "docs": [
              "Ring of the last `ROOTS` roots."
            ],
            "type": {
              "array": [
                {
                  "array": [
                    "u8",
                    32
                  ]
                },
                2048
              ]
            }
          }
        ]
      }
    },
    {
      "name": "treeAdvanced",
      "docs": [
        "Tree `tree` is now the active tree (the previous one is closed: read-only, its roots stay valid)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "tree",
            "type": "u32"
          }
        ]
      }
    },
    {
      "name": "withdrawn",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "nf1",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "nf2",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "recipient",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "fee",
            "type": "u64"
          }
        ]
      }
    }
  ],
  "constants": [
    {
      "name": "configTimelockDevnet",
      "type": "i64",
      "value": "600"
    },
    {
      "name": "configTimelockLocalnet",
      "docs": [
        "Delay between `propose_config` and `apply_config` for exit-affecting settings (§12 F-04), by cluster."
      ],
      "type": "i64",
      "value": "0"
    },
    {
      "name": "configTimelockMainnet",
      "type": "i64",
      "value": "259200"
    },
    {
      "name": "maxAttestationTtl",
      "type": "i64",
      "value": "86400"
    },
    {
      "name": "maxFeeCeiling",
      "docs": [
        "Hard ceiling for `Config.max_fee` (1 USDC; §12 F-01). The fee is always paid to Treasury USDC."
      ],
      "type": "u64",
      "value": "1000000"
    },
    {
      "name": "maxValidFor",
      "docs": [
        "A proof can be submitted until at most this many seconds after now (`valid_until ≤ now + MAX_VALID_FOR`; I-07)."
      ],
      "type": "i64",
      "value": "3600"
    },
    {
      "name": "minAttestationTtl",
      "docs": [
        "Bounds for `Config.attestation_max_ttl` (seconds; §12 F-04)."
      ],
      "type": "i64",
      "value": "300"
    },
    {
      "name": "rolloverMargin",
      "docs": [
        "`advance_tree` is allowed once the active tree has at most this many free leaves (§12 F-02). Leaves are inserted",
        "in pairs and the capacity is even, so a pair insert never fails part-way; the margin is sized so that a keeper",
        "rolls over long before the tree fills: the tree's write lock limits it to ~545 leaves per block (12M CU per writable",
        "account per block / ~44k CU per insert, two leaves each), so 2^17 leaves take at least ~240 slots to consume. If",
        "the tree does fill, every insert fails with `TreeFull` until anyone calls `advance_tree`; proofs stay valid",
        "(they reference their input tree), so exits are delayed by one transaction, never blocked."
      ],
      "type": "u64",
      "value": "131072"
    },
    {
      "name": "rootHistory",
      "type": "u32",
      "value": "2048"
    },
    {
      "name": "treeAccountBytes",
      "type": "u32",
      "value": "66880"
    },
    {
      "name": "treeGrowthBytes",
      "type": "u32",
      "value": "10240"
    }
  ]
};
