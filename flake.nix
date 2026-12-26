{
  description = "A TypeScript client for engines that speak the Universal Gungi Interface (UGI)";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";

  outputs =
    { self, nixpkgs }:
    let
      inherit (nixpkgs) lib;
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      forAllSystems = f: lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});

      # What package-lock.json names, for the tools and the tests. The library itself needs nothing.
      nodeModules =
        pkgs:
        pkgs.importNpmLock.buildNodeModules {
          npmRoot = ./.;
          nodejs = pkgs.nodejs_22;
        };
    in
    {
      packages = forAllSystems (pkgs: {
        default = pkgs.buildNpmPackage {
          pname = "ugi-client";
          version = (lib.importJSON ./package.json).version;
          src = self;
          nodejs = pkgs.nodejs_22;
          npmDeps = pkgs.importNpmLock { npmRoot = ./.; };
          npmConfigHook = pkgs.importNpmLock.npmConfigHook;
          meta = {
            description = "Start, ask and stop Gungi engines that speak the Universal Gungi Interface";
            license = lib.licenses.mit;
          };
        };
      });

      apps = forAllSystems (pkgs: {
        generate =
          let
            generator = pkgs.runCommand "ugi-client-generator" { } ''
              mkdir $out
              cp ${./scripts/generate.mjs} $out/generate.mjs
              ln -s ${nodeModules pkgs}/node_modules $out/node_modules
            '';
          in
          {
            type = "app";
            program = lib.getExe (
              pkgs.writeShellScriptBin "generate" ''
                exec ${lib.getExe pkgs.nodejs_22} ${generator}/generate.mjs "$@"
              ''
            );
            meta.description = "Makes src/generated again from spec";
          };
      });

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShellNoCC {
          packages = [
            pkgs.nodejs_22
            pkgs.biome
            pkgs.nixfmt
          ];
        };
      });

      formatter = forAllSystems (
        pkgs:
        pkgs.writeShellApplication {
          name = "format";
          runtimeInputs = [
            pkgs.biome
            pkgs.nixfmt
          ];
          text = ''
            biome check --write .
            nixfmt flake.nix
          '';
        }
      );

      checks = forAllSystems (
        pkgs:
        let
          check =
            name: tools: script:
            pkgs.runCommand "ugi-client-${name}" { nativeBuildInputs = tools; } ''
              cp -r ${self}/. .
              chmod -R u+w .
              ln -s ${nodeModules pkgs}/node_modules node_modules
              ${script}
              touch $out
            '';
        in
        {
          build = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
          tests-node-22 = check "tests-node-22" [ pkgs.nodejs_22 ] "npm test";
          tests-node-24 = check "tests-node-24" [ pkgs.nodejs_24 ] "npm test";
          tests-node-26 = check "tests-node-26" [ pkgs.nodejs_26 ] "npm test";
          types = check "types" [ pkgs.nodejs_22 ] "npm run typecheck";
          generated = check "generated" [ pkgs.nodejs_22 ] "npm run generate -- --check";
          lint = check "lint" [ pkgs.biome ] "biome lint --error-on-warnings .";
          format = check "format" [ pkgs.biome pkgs.nixfmt ] ''
            biome format .
            nixfmt --check flake.nix
          '';
          spec = check "spec" [ ] "cd spec && sha256sum --check SHA256SUMS";
        }
      );
    };
}
