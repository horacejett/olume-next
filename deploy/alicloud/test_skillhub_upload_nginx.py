"""复用市场安装器的真实复制/散列/原子替换/回退验收，只替换本批路径和候选。"""
import unittest
import test_market_upload_nginx as market


class SkillHubNginxInstallerTests(market.MarketNginxInstallerTests):
    candidate_file = 'nginx-skillhub-cloud.conf'
    installer_file = 'install-skillhub-upload-nginx.sh'
    addition_pattern = r'    # 个人技能原包上限200MiB[^\n]*\n    location \^~ /api/skills-hub/uploads/ \{\n(?:[^\n]*\n){4}    \}\n'
    stage = 'olume-skillhub-nginx-20261103'
    upload_file = 'skillhub-nginx-candidate-20261103.conf'
    route = 'location ^~ /api/skills-hub/uploads/'


if __name__ == '__main__':
    unittest.main()
